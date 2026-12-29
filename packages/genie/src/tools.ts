import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  type Account,
  type Cart,
  type ErrorCode,
  errorResponseSchema,
  type MenuResult,
  type Order,
  type PlaceOrderResult,
  type Preview,
  type SearchResult,
} from "@twiggy/contracts";
import type { ToolDefinition } from "./llm/types.ts";

/** What each tool of the MCP server returns. */
export type ToolResults = {
  search_restaurants: SearchResult;
  get_menu: MenuResult;
  add_to_cart: Cart;
  view_cart: Cart;
  preview_order: Preview;
  place_order: PlaceOrderResult;
  track_order: Order;
  cancel_order: Order;
  get_account: Account;
};
export type ToolName = keyof ToolResults;
export type ToolOutcome<Result = Record<string, unknown>> =
  | { ok: true; result: Result; ms: number }
  | {
      ok: false;
      /** `UNKNOWN` means the call failed in transit, so it may or may not have taken effect. */
      error: { code: ErrorCode | "UNKNOWN" | "NOT_ALLOWED"; message: string; details?: unknown };
      ms: number;
    };
export type ToolSession = {
  definitions: ToolDefinition[];
  call<N extends ToolName>(name: N, args: Record<string, unknown>): Promise<ToolOutcome<ToolResults[N]>>;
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
    async call<N extends ToolName>(name: N, args: Record<string, unknown>) {
      const started = performance.now();
      const ms = () => Math.round(performance.now() - started);
      try {
        const result = await client.callTool({ name, arguments: args }, { timeout: TOOL_TIMEOUT_MS });
        if (!result.isError) {
          // The server has checked it against the output schema of this tool.
          return { ok: true, result: (result.structuredContent ?? {}) as ToolResults[N], ms: ms() };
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
