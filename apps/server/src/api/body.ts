import type { Context } from "hono";
import type { z } from "zod";
import { CommerceError } from "@twiggy/commerce";

/** Reads and checks a JSON body. An empty body counts as `{}`. */
export async function readBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
  const text = await c.req.text();
  let value: unknown = {};
  try {
    if (text) value = JSON.parse(text);
  } catch {
    throw new CommerceError("VALIDATION_FAILED", "The body is not valid JSON.");
  }
  return schema.parse(value);
}
