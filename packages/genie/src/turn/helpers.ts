// Small functions without any state.
import type { ToolDefinition } from "../llm/types.ts";
import { slimSchema } from "../llm/tokens.ts";
import type { ToolOutcome } from "../tools.ts";

/** Arguments of `add_to_cart` that only code may set. The model is not told about them. */
export const CODE_ONLY = ["replace_cart", "expected_cart", "max_total"];
/** An argument list as the model wrote it or as code completed it. The server checks every one of them. */
export type Args = Record<string, unknown>;
export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
export const refuse = (message: string): ToolOutcome => ({
  ok: false,
  error: { code: "NOT_ALLOWED", message },
  ms: 0,
});
export const titleCase = (name: string) => name.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
/** Leaves out what the database cannot store: the zero character, and half of a character that has two parts. */
export function storable<T>(value: T): T;
export function storable(value: unknown): unknown {
  if (typeof value === "string") return value.replace(/\0|\p{Surrogate}/gu, "");
  if (Array.isArray(value)) return value.map((v: unknown) => storable(v));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [storable(key), storable(v)]));
}
/** Closes the gap that a removed item leaves in a numbered list. */
export const renumber = (text: string) => {
  let n = 0;
  return text.replace(/^(\s*)\d+\. /gm, (_, space: string) => `${space}${++n}. `);
};
export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const without = (value: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
/** Code sets the number of search results, and the model never sees the ids of addresses. */
const HIDDEN: Record<string, string[] | undefined> = {
  add_to_cart: CODE_ONLY,
  search_restaurants: ["limit"],
  preview_order: ["address_id"],
};
/** What the model is told about a tool. The MCP contract stays as it is, and the server checks every argument against it. */
export const forModel = (t: ToolDefinition): ToolDefinition => {
  const schema = slimSchema(t.inputSchema);
  const hidden = HIDDEN[t.name];
  return {
    ...t,
    inputSchema:
      hidden && isObject(schema.properties)
        ? { ...schema, properties: without(schema.properties, hidden) }
        : schema,
  };
};
export const lower = (a: unknown, b: number | null) =>
  typeof a === "number" ? Math.min(a, b ?? a) : (b ?? undefined);
