import type { z } from "zod";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** What a reader of a result has no use for. The server has checked the result already. */
const OUTPUT_LIMITS = [
  ...["additionalProperties", "propertyNames", "pattern", "minimum", "maximum"],
  ...["exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems"],
];

/** Leaves out what says nothing. Names, types, choices, descriptions and an input's real limits stay. */
function lean(schema: Json, io: "input" | "output"): Json {
  const kept = Object.entries(schema).filter(([key, value]) => {
    if (io === "output" && OUTPUT_LIMITS.includes(key)) return false;
    // Zod adds the largest whole numbers of JavaScript, and a long pattern for what `format` already says.
    if (typeof value === "number" && Math.abs(value) === Number.MAX_SAFE_INTEGER) return false;
    return !(key === "pattern" && "format" in schema);
  });
  return Object.fromEntries(
    kept.map(([key, value]) => {
      // The keys inside are names of fields, not keywords.
      if (key === "properties" && isObject(value)) {
        const fields = Object.entries(value).map(([name, s]) => [name, lean(s as Json, io)]);
        return [key, Object.fromEntries(fields)];
      }
      if (Array.isArray(value)) return [key, value.map((v: unknown) => (isObject(v) ? lean(v, io) : v))];
      return [key, isObject(value) ? lean(value, io) : value];
    }),
  );
}

/**
 * The same schema with a shorter description of itself. `tools/list` fills an assistant's context, so every character
 * counts there. The checks do not change: they use the schema and not its description.
 */
export function publish<T extends z.ZodObject>(schema: T): T {
  const standard = schema["~standard"];
  const describe = (io: "input" | "output") => (options: Parameters<typeof standard.jsonSchema.input>[0]) => {
    // Without `$schema`, MCP means the version that the SDK asks for.
    const { $schema: _, ...rest } = standard.jsonSchema[io](options);
    return lean(rest, io);
  };
  const jsonSchema = { input: describe("input"), output: describe("output") };
  // The SDK's types ask for the same kind of schema, but it only reads this one property.
  return { "~standard": { ...standard, jsonSchema } } as unknown as T;
}
