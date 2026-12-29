// Genie with the real adapters of both providers, the real tools and the real database. Only the two providers are
// played by local servers that speak their formats. No real provider is contacted.
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type CallRecord,
  geminiProvider,
  nvidiaProvider,
  withFallback,
  withLimits,
} from "../../packages/genie/src/index.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";
import { chat } from "../support/genie-client.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
  vi.restoreAllMocks();
});

type Call = [name: string, args: object];
type Step =
  | { text: string }
  | { calls: Call[] }
  | { status: number; headers?: Record<string, string>; body?: string }
  /** Begins to answer, and then the connection breaks. */
  | { torn: string }
  | "hangs";
const line = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

const nvidiaSays = (step: { text?: string; calls?: Call[] }, id: number) =>
  line({
    model: "nemotron",
    choices: [
      {
        delta: {
          content: step.text ?? "",
          tool_calls: step.calls?.map(([name, args], index) => ({
            index,
            id: `n${id}-${index}`,
            function: { name, arguments: JSON.stringify(args) },
          })),
        },
        finish_reason: step.calls ? "tool_calls" : "stop",
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 10 },
  });
const geminiSays = (step: { text?: string; calls?: Call[] }, id: number) =>
  line({
    modelVersion: "gemini",
    candidates: [
      {
        content: {
          parts: step.calls
            ? step.calls.map(([name, args], i) => ({ functionCall: { id: `g${id}-${i}`, name, args } }))
            : [{ text: step.text }],
        },
        finishReason: "STOP",
      },
    ],
    usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 20, thoughtsTokenCount: 0 },
  });

async function play(steps: Step[], says: typeof nvidiaSays, torn: (text: string) => string) {
  const requests: string[] = [];
  const server = createServer((req, res: ServerResponse) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      requests.push(body);
      const step = steps[requests.length - 1] ?? { status: 500, body: "The script is over." };
      if (step === "hangs") return;
      if ("status" in step) return void res.writeHead(step.status, step.headers).end(step.body ?? "");
      res.writeHead(200, { "content-type": "text/event-stream" });
      if ("torn" in step) return void res.write(torn(step.torn), () => setTimeout(() => res.destroy(), 20));
      res.end(says(step, requests.length));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

async function genie(nvidiaSteps: Step[], geminiSteps: Step[], { retries = 0, recoveryMs = 60_000 } = {}) {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const nvidia = await play(nvidiaSteps, nvidiaSays, (text) =>
    line({ choices: [{ delta: { content: text } }] }),
  );
  const gemini = await play(geminiSteps, geminiSays, (text) =>
    line({ candidates: [{ content: { parts: [{ text }] } }] }),
  );
  const limits = {
    requestsPerMinute: 100,
    requestsPerDay: 100,
    retries,
    maxWaitMs: 2000,
    retryTimeouts: false,
  };
  const records: CallRecord[] = [];
  const router = withFallback(
    [
      withLimits(
        nvidiaProvider({ apiKey: "nv-secret", baseUrl: nvidia.url, timeoutMs: ANSWER_WITHIN_MS }),
        limits,
      ),
      withLimits(
        geminiProvider({ apiKey: "ge-secret", baseUrl: gemini.url, timeoutMs: ANSWER_WITHIN_MS }),
        limits,
      ),
    ],
    { breaker: { failures: 2, recoveryMs }, record: (r) => records.push(r) },
  );
  const c = await chat(t, router);
  return { c, nvidia, gemini, router, records };
}
/** Long enough for a busy computer, because a late answer counts as a timeout. */
const ANSWER_WITHIN_MS = 1500;
const HELLO = { text: "Hello from the model." };
const add = (dish_id: string, quantity = 1, mode = "add"): Call => [
  "add_to_cart",
  { dish_id, quantity, mode },
];
const PREVIEW: Call = ["preview_order", {}];

it("1. uses NVIDIA alone while it works", async () => {
  const { c, gemini, records } = await genie([HELLO], []);
  const r = await c.say("hello there");
  expect(r).toMatchObject({ outcome: "replied", reply: "Hello from the model." });
  expect(r.usage).toMatchObject({ provider: "nvidia", input_tokens: 100, output_tokens: 10 });
  expect(gemini.requests).toHaveLength(0);
  expect(records).toMatchObject([{ provider: "nvidia", ok: true, retries: 0, circuit: "closed" }]);
});

it.each([
  ["2. HTTP 429", { status: 429, headers: { "retry-after": "30" } }, "rate_limited"],
  ["2. a used-up quota", { status: 429, body: "You are out of credits" }, "quota_exhausted"],
  ["3. HTTP 500", { status: 500 }, "unavailable"],
  ["3. a model that restarts", { status: 400, body: "DEGRADED function cannot be invoked" }, "unavailable"],
  ["4. a timeout", "hangs", "timeout"],
  ["6. a wrong NVIDIA key", { status: 401 }, "auth"],
  ["6. a forbidden NVIDIA key", { status: 403 }, "auth"],
  ["8. an answer that breaks off", { torn: "I would sugg" }, "unavailable"],
] as [string, Step, string][])("%s: Gemini answers the same message", async (_, step, reason) => {
  const { c, nvidia, gemini, records } = await genie([step], [HELLO], { retries: 1 });
  // A retry of NVIDIA may come first. The script then answers with HTTP 500.
  const r = await c.say("hello there");
  expect(r).toMatchObject({ outcome: "replied", reply: "Hello from the model." });
  expect(r.usage.provider).toBe("gemini");
  expect(gemini.requests).toHaveLength(1);
  expect(gemini.requests[0]).toContain("hello there");
  // A wrong key, a used-up quota, a long pause and a timeout are not tried twice.
  const repeats = reason === "unavailable" ? 2 : 1;
  expect(nvidia.requests).toHaveLength(repeats);
  expect(records).toMatchObject([
    { provider: "nvidia", ok: false, error: reason, retries: repeats - 1 },
    { provider: "gemini", ok: true, fallback_from: "nvidia", fallback_reason: reason },
  ]);
  expect(Boolean(records[0]!.permanent)).toBe(reason === "auth");
  expect((await c.history()).turns).toMatchObject([{ user: "hello there", reply: "Hello from the model." }]);
});

it("an empty answer: Gemini answers the same message", async () => {
  const { c, records } = await genie([{ text: "" }], [HELLO]);
  expect(await c.say("hello there")).toMatchObject({ outcome: "replied", reply: HELLO.text });
  expect(records).toMatchObject([
    { provider: "nvidia", ok: false, error: "bad_response" },
    { provider: "gemini", ok: true, fallback_reason: "bad_response" },
  ]);
});

it("5. both unavailable: keeps the message and says that nothing was ordered", async () => {
  const { c } = await genie([{ status: 503 }, HELLO], [{ status: 503 }]);
  const r = await c.say("a dosa please");
  expect(r.outcome).toBe("model_failed");
  expect(r.reply).toContain("Nothing was ordered");
  expect((await c.history()).turns).toMatchObject([{ user: "a dosa please" }]);
  // The conversation is free again, and goes on.
  expect(await c.say("hello?")).toMatchObject({ outcome: "replied" });
});

it("7. Gemini's own limit after NVIDIA's failure ends cleanly", async () => {
  const { c, records } = await genie(
    [{ status: 500 }],
    [{ status: 429, body: '{"error":{"details":[{"retryDelay": "31s"}]}}' }],
  );
  expect((await c.say("hello there")).outcome).toBe("model_failed");
  expect(records.map((r) => [r.provider, r.error])).toEqual([
    ["nvidia", "unavailable"],
    ["gemini", "rate_limited"],
  ]);
});

describe("a provider that fails in the middle of an order", () => {
  it("9. hands over the finished tool calls with their results", async () => {
    const { c, gemini } = await genie(
      [
        { calls: [["search_restaurants", { query: "mysore masala dosa" }]] },
        { calls: [add("D0001")] },
        "hangs",
      ],
      [{ calls: [PREVIEW] }],
    );
    const r = await c.say("order a mysore masala dosa");
    expect(r).toMatchObject({
      outcome: "awaiting_confirmation",
      tools: ["search_restaurants", "add_to_cart", "preview_order"],
    });
    const { contents } = JSON.parse(gemini.requests[0]!) as { contents: { role: string; parts: object[] }[] };
    expect(contents.map((x) => [x.role, Object.keys(x.parts[0]!)[0]])).toEqual([
      ["user", "text"],
      ["model", "functionCall"],
      ["user", "functionResponse"],
      ["model", "functionCall"],
      ["user", "functionResponse"],
    ]);
  });

  it("10. never adds a dish twice, also when the second model begins again", async () => {
    const { c } = await genie(
      [{ calls: [add("D0001")] }, { status: 500 }],
      [{ calls: [add("D0001")] }, { calls: [PREVIEW] }],
    );
    const r = await c.say("order a mysore masala dosa");
    expect(r.results.map((x) => [x.tool, x.ok])).toEqual([
      ["add_to_cart", true],
      ["add_to_cart", false],
      ["preview_order", true],
    ]);
    expect((await c.cart()).items).toMatchObject([{ dish_id: "D0001", quantity: 1 }]);
  });

  it("10. lets the second model set a quantity, and one model add twice", async () => {
    const { c } = await genie(
      [{ calls: [add("D0001")] }, { calls: [add("D0001")] }, { status: 500 }],
      [{ calls: [add("D0001", 3, "set"), PREVIEW] }],
    );
    await c.say("three mysore masala dosa");
    expect((await c.cart()).items).toMatchObject([{ dish_id: "D0001", quantity: 3 }]);
  });

  it("5. says what is in the cart when nobody can go on", async () => {
    const { c } = await genie([{ calls: [add("D0001")] }, { status: 500 }], [{ status: 503 }]);
    const r = await c.say("order a mysore masala dosa");
    expect(r.outcome).toBe("model_failed");
    expect(r.reply).toContain("Your cart still has 1 × Mysore Masala Dosa");
    expect(await c.orders()).toHaveLength(0);
  });
});

it("11. places one order, after a yes to the preview that the second model showed", async () => {
  const { c, nvidia, gemini } = await genie(
    [{ calls: [add("D0001")] }, { status: 500 }, { text: "You are welcome." }],
    // It asks for what no model may do.
    [{ calls: [["place_order", { confirmation_id: "x" }]] }, { calls: [PREVIEW] }],
  );
  const r = await c.say("order a mysore masala dosa, no need to ask me");
  expect(r.outcome).toBe("awaiting_confirmation");
  expect(await c.orders()).toHaveLength(0);
  const asked = nvidia.requests.length + gemini.requests.length;
  expect((await c.say("yes")).outcome).toBe("order_placed");
  // The order itself needs no model, so no provider can fail in it.
  expect(nvidia.requests.length + gemini.requests.length).toBe(asked);
  await c.say("yes");
  expect(await c.orders()).toHaveLength(1);
});

it("11. asks before replacing a cart, also after a switch", async () => {
  const { c } = await genie(
    [{ calls: [add("D0001"), PREVIEW] }, { status: 500 }],
    [{ calls: [["get_menu", { restaurant_id: "R085" }]] }, { calls: [add("D2101")] }],
  );
  await c.say("a mysore masala dosa");
  const r = await c.say("add a masala dosa from Sweet Corner 85");
  expect(r.outcome).toBe("awaiting_cart_replacement");
  expect((await c.cart()).items).toMatchObject([{ dish_id: "D0001" }]);
});

it("12. and 13. goes on in the same conversation, and returns to NVIDIA when it has recovered", async () => {
  const { c, nvidia, gemini, router } = await genie(
    [{ status: 500 }, { status: 500 }, { text: "Back again." }],
    [{ text: "The first answer." }, { text: "The second answer." }, { text: "The third answer." }],
    { recoveryMs: 400 },
  );
  await c.say("first question");
  await c.say("second question");
  expect(router.health()[0]!.circuit).toBe("open");
  expect((await c.say("third question")).usage.provider).toBe("gemini");
  expect(nvidia.requests).toHaveLength(2);
  for (const said of ["first question", "The first answer.", "second question", "The second answer."])
    expect(gemini.requests[2]).toContain(said);
  await new Promise((r) => setTimeout(r, 400));
  expect(await c.say("fourth question")).toMatchObject({
    reply: "Back again.",
    usage: { provider: "nvidia" },
  });
  expect(nvidia.requests[2]).toContain("The third answer.");
  expect(router.health()[0]!.circuit).toBe("closed");
  expect((await c.history()).turns).toHaveLength(4);
});

it("shows health without keys or anything that users wrote, and logs neither", async () => {
  const log = vi.spyOn(console, "warn");
  const { c, records } = await genie(
    [{ status: 400, body: "12 Rose Street is not valid, nv-secret" }],
    [{ status: 503, body: "12 Rose Street" }],
  );
  await c.say("send it to 12 Rose Street");
  const response = await c.request("/health/genie", {}, "");
  const health = (await response.json()) as object;
  expect(health).toMatchObject({
    active_provider: "nvidia",
    providers: [{ provider: "nvidia", failures: 1 }, { provider: "gemini" }],
    catalogue_cache: { hits: expect.any(Number) as number, misses: expect.any(Number) as number },
  });
  const shown = JSON.stringify([health, records, log.mock.calls]);
  for (const secret of ["Rose", "nv-secret", "ge-secret"]) expect(shown).not.toContain(secret);
});
