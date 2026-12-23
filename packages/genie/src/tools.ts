import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { type ErrorCode, errorResponseSchema } from "@twiggy/contracts";
import type { ToolDefinition } from "./llm/types.ts";

export type ToolOutcome =
  | { ok: true; result: Record<string, unknown>; ms: number }
  | {
      ok: false;
      /** `UNKNOWN` means the call failed in transit, so it may or may not have taken effect. */
      error: { code: ErrorCode | "UNKNOWN" | "NOT_ALLOWED"; message: string; details?: unknown };
      ms: number;
    };
export type ToolSession = {
  definitions: ToolDefinition[];
  call(name: string, args: Record<string, unknown>): Promise<ToolOutcome>;
  close(): Promise<void>;
};
/** Handles one HTTP request to the MCP endpoint. */
export type McpFetch = (request: Request) => Promise<Response>;

const TOOL_TIMEOUT_MS = 15_000;

/** Opens the same MCP endpoint that external assistants use, with the user's own token. */
export async function openTools(mcp: McpFetch, token: string): Promise<ToolSession> {
  const client = new Client(
    { name: "genie", version: "0.1.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(
    // The address is a placeholder: requests go straight to the handler in this process.
    new StreamableHTTPClientTransport(new URL("http://genie.internal/mcp"), {
      fetch: (url, init) => mcp(new Request(url, init)),
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const { tools } = await client.listTools();
  return {
    definitions: tools.map((t) => {
      const { $schema: _, ...inputSchema } = t.inputSchema as Record<string, unknown>;
      return { name: t.name, description: t.description ?? "", inputSchema };
    }),
    async call(name, args) {
      const started = performance.now();
      const ms = () => Math.round(performance.now() - started);
      try {
        const result = await client.callTool({ name, arguments: args }, { timeout: TOOL_TIMEOUT_MS });
        if (!result.isError) {
          return { ok: true, result: (result.structuredContent ?? {}) as Record<string, unknown>, ms: ms() };
        }
        const [first] = result.content;
        const text = first?.type === "text" ? first.text : "The tool failed.";
        return { ok: false, error: readError(text), ms: ms() };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: { code: "UNKNOWN", message }, ms: ms() };
      }
    },
    close: () => client.close(),
  };
}

function readError(text: string) {
  try {
    const { code, message, details } = errorResponseSchema.parse(JSON.parse(text)).error;
    return { code, message, ...(details && { details }) };
  } catch {
    // The SDK reports arguments that do not match the schema as plain text.
    return { code: "VALIDATION_FAILED" as const, message: text.slice(0, 500) };
  }
}
