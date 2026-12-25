import { LlmError, type Message, type ToolDefinition } from "./types.ts";

/**
 * A careful estimate, made before sending. Providers count exactly, but only afterwards. JSON has about three characters
 * a token with both models. Hindi and other scripts are counted as one token for each character.
 */
export function estimateTokens(value: unknown): number {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  // eslint-disable-next-line no-control-regex -- everything outside ASCII
  const other = text.match(/[^\x00-\x7f]/g)?.length ?? 0;
  return Math.ceil((text.length - other) / 2.8 + other);
}

/** Limits that the server checks anyway. They cost tokens in every request and change nothing. */
const CHECKED_BY_SERVER = new Set([
  "additionalProperties",
  "default",
  "exclusiveMaximum",
  "exclusiveMinimum",
  "format",
  "maxItems",
  "maxLength",
  "maximum",
  "minItems",
  "minLength",
  "minimum",
  "pattern",
]);
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The same schema without `CHECKED_BY_SERVER`. Names, types, choices and descriptions stay. */
export function slimSchema(schema: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      if (CHECKED_BY_SERVER.has(key)) return [];
      if (key === "properties" && isObject(value)) {
        const inside = Object.entries(value).map(([name, s]) => [name, isObject(s) ? slimSchema(s) : s]);
        return [[key, Object.fromEntries(inside)]];
      }
      return [[key, isObject(value) ? slimSchema(value) : value]];
    }),
  );
}

const LOOKUPS = new Set(["search_restaurants", "get_menu"]);
type ToolMessage = Extract<Message, { role: "tool" }>;
const isLookup = (m: Message): m is ToolMessage => m.role === "tool" && LOOKUPS.has(m.name);
/** A result goes as a whole or not at all. A list with some allergens missing would be worse than none. */
const leftOut = (m: ToolMessage, note: string): Message => ({ ...m, result: { note } });

/** The same menu or search result is sent once, where it was seen last. */
function withoutRepeats(messages: readonly Message[]): Message[] {
  const later = new Set<string>();
  return messages
    .toReversed()
    .map((m) => {
      if (!isLookup(m) || m.isError) return m;
      const content = m.name + JSON.stringify(m.result);
      if (later.has(content)) return leftOut(m, "The same result follows below.");
      later.add(content);
      return m;
    })
    .toReversed();
}

type Parts = {
  system: string;
  tools: readonly ToolDefinition[];
  /** Earlier messages of the user, each with everything that answered it. */
  history: readonly Message[];
  /** The message that is being answered, with its tool calls and their results. */
  current: readonly Message[];
  /** What came before `history`, in a few words. */
  summary?: string;
  maxInputTokens: number;
};

/**
 * Puts a request together that stays inside the budget. The instructions, the tools, the user's new message and every
 * cart, preview and order result of this turn are never shortened. The profile and the chat's own limits are in the
 * instructions, so nothing left out here can weaken a rule.
 */
export function fitRequest({ system, tools, history, current, summary, maxInputTokens }: Parts): {
  messages: Message[];
  estimate: number;
} {
  const fixed = estimateTokens(system) + estimateTokens(tools);
  let turns: Message[][] = [];
  for (const m of history) {
    if (m.role === "user" || !turns.length) turns.push([m]);
    else turns.at(-1)!.push(m);
  }
  let now = [...current];
  const put = () => {
    const all = withoutRepeats([...turns.flat(), ...now]);
    const [first, ...rest] = all;
    // In front of the user's own words and not in the instructions, because it quotes the user.
    if (summary && first?.role === "user") {
      return [{ role: "user" as const, text: `(${summary})\n\n${first.text}` }, ...rest];
    }
    return all;
  };
  const size = (messages: Message[]) =>
    // `native` repeats a message in one provider's own form, and only one of both forms is sent.
    fixed +
    messages.reduce(
      (n, m) => n + estimateTokens(m.role === "assistant" ? { ...m, native: undefined } : m),
      0,
    );
  const fits = () => size(put()) <= maxInputTokens;

  for (let i = 0; i < turns.length && !fits(); i++) {
    turns[i] = turns[i]!.map((m) => (isLookup(m) ? leftOut(m, "Left out. Search again if you need it.") : m));
  }
  while (turns.length && !fits()) turns = turns.slice(1);
  if (!fits()) {
    const newest = now.findLastIndex(isLookup);
    now = now.map((m, i) =>
      isLookup(m) && i !== newest ? leftOut(m, "Left out. Use the newest result below.") : m,
    );
  }
  const messages = put();
  const estimate = size(messages);
  if (estimate > maxInputTokens) {
    const why = `The request needs about ${estimate} tokens, and ${maxInputTokens} are allowed.`;
    throw new LlmError("genie", "bad_request", why, null, { own: true });
  }
  return { messages, estimate };
}
