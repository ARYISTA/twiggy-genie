import { describe, expect, it } from "vitest";
import { estimateTokens, fitRequest, type Message, slimSchema } from "../../packages/genie/src/index.ts";
import { historyFor, summaryFor } from "../../packages/genie/src/conversations.ts";

const user = (text: string): Message => ({ role: "user", text });
const answer = (text: string): Message => ({ role: "assistant", text, toolCalls: [] });
const tool = (name: string, result: unknown): Message => ({
  role: "tool",
  callId: "c",
  name,
  result,
  isError: false,
});
const menu = (n: number) => ({
  dishes: Array.from({ length: 40 }, (_, i) => ({ id: `D${n}${i}`, allergens: ["peanut"], price: 100 })),
});
const history = [1, 2, 3, 4].flatMap((n) => [
  user(`question ${n}`),
  tool("get_menu", menu(n)),
  answer(`answer ${n}`),
]);
const fit = (maxInputTokens: number, change = {}) =>
  fitRequest({
    system: "rules",
    tools: [],
    history,
    current: [user("now"), tool("view_cart", { total: 5 }), tool("get_menu", menu(9))],
    maxInputTokens,
    ...change,
  });

describe("the token budget", () => {
  it("changes nothing that fits", () => {
    const { messages } = fit(100_000);
    expect(messages).toHaveLength(history.length + 3);
    expect(messages.slice(0, -3)).toEqual(history);
  });
  it.each([6000, 3000, 2000, 1500])("stays inside %i tokens and keeps what matters", (max) => {
    const { messages, estimate } = fit(max);
    expect(estimate).toBeLessThanOrEqual(max);
    expect(messages.length === 0 ? 0 : estimateTokens(messages)).toBeLessThanOrEqual(max);
    expect(messages.slice(-3)).toEqual([
      user("now"),
      tool("view_cart", { total: 5 }),
      tool("get_menu", menu(9)),
    ]);
    expect(messages[0]!.role).toBe("user");
  });
  it("leaves out old menus before old words, and always a whole menu", () => {
    const { messages } = fit(3000);
    expect(messages.filter((m) => m.role === "assistant")).toHaveLength(4);
    for (const m of messages) {
      if (m.role !== "tool" || m.name !== "get_menu") continue;
      const r = m.result as { note?: string; dishes?: unknown[] };
      expect(r.note ? r.dishes : r.dishes?.length).toBe(r.note ? undefined : 40);
    }
  });
  it("refuses to send what cannot fit", () => {
    expect(() => fit(100)).toThrow("tokens");
  });
  it("sends the same result once, where it was seen last", () => {
    const { messages } = fit(100_000, { current: [user("again"), tool("get_menu", menu(4))] });
    const menus = messages.filter((m) => m.role === "tool").map((m) => m.result);
    expect(menus.at(-1)).toEqual(menu(4));
    expect(menus.at(-2)).toEqual({ note: "The same result follows below." });
    expect(menus.slice(0, 3)).toEqual([menu(1), menu(2), menu(3)]);
  });
  it("counts Hindi letters one by one", () => {
    expect(estimateTokens("डोसा")).toBe(4);
    expect(estimateTokens("abcdefghijklmn")).toBe(5);
  });
});

it("tells the model names, types and descriptions, but not the limits that the server checks", () => {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["minimum"],
    properties: {
      // A field may have the name of a limit.
      minimum: { type: "integer", minimum: 0, maximum: 5, description: "Lowest, 0 to 5." },
      tags: { type: "array", maxItems: 2, items: { type: "string", minLength: 1, enum: ["a"] } },
    },
  };
  expect(slimSchema(schema)).toEqual({
    type: "object",
    required: ["minimum"],
    properties: {
      minimum: { type: "integer", description: "Lowest, 0 to 5." },
      tags: { type: "array", items: { type: "string", enum: ["a"] } },
    },
  });
});

it("sums up what is too old to be sent, and keeps the newest turns as they are", () => {
  const turn = (n: number) => ({
    userText: `message ${n} ${"x".repeat(200)}`,
    messages: [user(`message ${n}`), answer("fine")],
    trace: [
      { tool: "add_to_cart", ok: n === 1, arguments: {}, result: {}, ms: 1 },
      { tool: "search_restaurants", ok: true, arguments: {}, result: menu(1), ms: 1 },
    ],
  });
  const turns = Array.from({ length: 30 }, (_, n) => turn(n));
  expect(summaryFor(turns.slice(0, 8))).toBe("");
  const short = summaryFor(turns.slice(0, 10));
  expect(short).toContain("message 0");
  expect(short).toMatch(/message 1 x+…": cart changed/);
  expect(short).not.toContain("message 2");
  expect(estimateTokens(summaryFor(turns))).toBeLessThan(700);
  expect(historyFor(turns).filter((m) => m.role === "user")).toHaveLength(8);
  const { messages } = fitRequest({
    system: "",
    tools: [],
    history: historyFor(turns.slice(0, 10)),
    current: [user("now")],
    summary: short,
    maxInputTokens: 5000,
  });
  expect(messages[0]).toMatchObject({ role: "user", text: expect.stringContaining(short) as string });
  expect(messages.at(-1)).toEqual(user("now"));
});
