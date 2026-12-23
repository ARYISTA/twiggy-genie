// Proves that one SDK v2 endpoint serves current and 2025-era clients with per-user bearer auth.
// It uses a throwaway tool. The eight Twiggy tools arrive in Phase 3.
import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  createMcpHandler,
  McpServer,
  OAuthError,
  OAuthErrorCode,
  requireBearerAuth,
} from "@modelcontextprotocol/server";
import { Client as V1Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as V1Transport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Hono } from "hono";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";

const USERS: Record<string, string> = { "token-a": "alice", "token-b": "bob" };
const requestInit = (token: string) => ({ requestInit: { headers: { Authorization: `Bearer ${token}` } } });
let server: ServerType;
let url: URL;

beforeAll(async () => {
  const gate = requireBearerAuth({
    verifier: {
      verifyAccessToken: (token) => {
        const clientId = USERS[token];
        if (!clientId) return Promise.reject(new OAuthError(OAuthErrorCode.InvalidToken, "Unknown token"));
        return Promise.resolve({
          token,
          clientId,
          scopes: [],
          expiresAt: Math.floor(Date.now() / 1000) + 60,
        });
      },
    },
  });
  const handler = createMcpHandler(() => {
    const mcp = new McpServer({ name: "compat", version: "0.0.0" });
    mcp.registerTool(
      "whoami",
      {
        description: "Returns the caller",
        inputSchema: z.object({}),
        outputSchema: z.object({ user: z.string() }),
      },
      (_args, ctx) => {
        const user = ctx.http?.authInfo?.clientId ?? "none";
        return { content: [{ type: "text", text: user }], structuredContent: { user } };
      },
    );
    return mcp;
  });
  const app = new Hono().all("/mcp", async (c) => {
    const auth = await gate(c.req.raw);
    return auth instanceof Response ? auth : handler.fetch(c.req.raw, { authInfo: auth });
  });
  await new Promise<void>((ready) => {
    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => ready());
  });
  url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
});
afterAll(() => new Promise((done) => server.close(done)));

it.each([
  ["2026-07-28 client", { versionNegotiation: { mode: { pin: "2026-07-28" } } }, "modern"],
  ["v2 client with default options", {}, "legacy"],
] as const)("serves a %s", async (_label, options, era) => {
  const client = new Client({ name: "test", version: "0.0.0" }, options);
  await client.connect(new StreamableHTTPClientTransport(url, requestInit("token-a")));
  expect(client.getProtocolEra()).toBe(era);
  expect((await client.listTools()).tools[0]).toMatchObject({
    name: "whoami",
    outputSchema: { type: "object" },
  });
  expect(await client.callTool({ name: "whoami", arguments: {} })).toMatchObject({
    structuredContent: { user: "alice" },
  });
  await client.close();
});

it("serves an SDK v1 client and keeps concurrent users apart", async () => {
  const whoami = async (token: string) => {
    const client = new V1Client({ name: "test", version: "0.0.0" });
    await client.connect(new V1Transport(url, requestInit(token)));
    const result = await client.callTool({ name: "whoami", arguments: {} });
    await client.close();
    return result.structuredContent;
  };
  expect(await Promise.all([whoami("token-a"), whoami("token-b")])).toEqual([
    { user: "alice" },
    { user: "bob" },
  ]);
});

it.each([undefined, "Bearer wrong"])("answers 401 for authorization %j", async (authorization) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
    body: "{}",
  });
  expect(response.status).toBe(401);
  expect(response.headers.get("www-authenticate")).toContain("Bearer");
});
