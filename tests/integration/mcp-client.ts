import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect } from "vitest";
import { type ErrorCode, errorResponseSchema, evalTokenResponseSchema } from "@twiggy/contracts";
import { createApp } from "../../apps/server/src/app.ts";
import { createTestCommerce } from "./commerce.ts";

export type Era = "modern" | "legacy";

/** The real server on a real port, reached only through HTTP: the eval endpoint for tokens and /mcp for tools. */
export async function createTestServer() {
  const t = await createTestCommerce();
  const app = createApp(t.ctx, { clientKey: () => "test", allowedHosts: ["127.0.0.1"] });
  let server!: ServerType;
  await new Promise<void>((ready) => {
    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => ready());
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const clients: Client[] = [];

  const requestToken = (body: unknown) =>
    fetch(`${origin}/api/eval/token`, { method: "POST", body: JSON.stringify(body) });
  const newToken = async (profile: object = {}) => {
    const response = await requestToken({ diet: "nonveg", allergens: [], city: "Bengaluru", ...profile });
    expect(response.status).toBe(200);
    return evalTokenResponseSchema.parse(await response.json()).token;
  };
  const connect = async (token: string, era: Era = "modern") => {
    const client = new Client(
      { name: "twiggy-test", version: "0.0.0" },
      era === "modern" ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {},
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    expect(client.getProtocolEra()).toBe(era);
    clients.push(client);

    const raw = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args });
    return {
      client,
      raw,
      /** Calls a tool that must succeed and returns its structured content. */
      async call(name: string, args?: Record<string, unknown>) {
        const result = await raw(name, args);
        if (result.isError) throw new Error(`${name} failed: ${JSON.stringify(result.content)}`);
        return result.structuredContent as Record<string, unknown>;
      },
      /** Calls a tool that must be refused with this code. */
      async refused(name: string, args: Record<string, unknown>, code: ErrorCode) {
        const result = await raw(name, args);
        expect(result.isError, JSON.stringify(result.content)).toBe(true);
        const [first] = result.content;
        const { error } = errorResponseSchema.parse(JSON.parse(first?.type === "text" ? first.text : ""));
        expect(error.code).toBe(code);
        return error;
      },
    };
  };
  return {
    ...t,
    origin,
    requestToken,
    newToken,
    connect,
    newClient: async (profile: object = {}, era?: Era) => connect(await newToken(profile), era),
    async stop() {
      await Promise.all(clients.map((c) => c.close()));
      await new Promise((done) => server.close(done));
      await t.drop();
    },
  };
}
export type TestServer = Awaited<ReturnType<typeof createTestServer>>;
