// Adapters talk to a local stub that speaks each provider's documented format. No real provider is contacted.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  type FakeStep,
  fakeProvider,
  geminiProvider,
  LlmError,
  type LlmEvent,
  type LlmProvider,
  type LlmRequest,
  type Message,
  nvidiaProvider,
  providerFromConfig,
  llmConfigSchema,
  withFallback,
  withLimits,
} from "../../packages/genie/src/index.ts";

type Body = { messages: unknown[]; contents: unknown[] };
type Reply = { status?: number; headers?: Record<string, string>; body: string | string[]; hang?: boolean };
let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

async function stub(...replies: Reply[]) {
  const seen: { url: string; headers: Record<string, unknown>; body: Body }[] = [];
  server = createServer((req, res) => {
    let data = "";
    req.on("data", (d) => (data += d));
    req.on("end", () => {
      seen.push({ url: req.url!, headers: req.headers, body: JSON.parse(data) as Body });
      const reply = replies[Math.min(seen.length, replies.length) - 1]!;
      res.writeHead(reply.status ?? 200, { "content-type": "text/event-stream", ...reply.headers });
      for (const part of [reply.body].flat()) res.write(part);
      if (!reply.hang) res.end();
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}
const sse = (...events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");
const tools = [{ name: "view_cart", description: "Shows the cart", inputSchema: { type: "object" } }];
const ask = (messages: Message[] = [{ role: "user", text: "hi" }]): LlmRequest => ({
  system: "Be brief.",
  messages,
  tools,
  maxOutputTokens: 100,
});
async function collect(provider: LlmProvider, request = ask()) {
  const events: LlmEvent[] = [];
  for await (const e of provider.stream(request)) events.push(e);
  const last = events.at(-1);
  if (last?.type !== "finish") throw new Error("no finish");
  return { events, ...last };
}
const failure = async (work: Promise<unknown>) => {
  const error = await work.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(LlmError);
  return error as LlmError;
};
const conversation: Message[] = [
  { role: "user", text: "cart?" },
  { role: "assistant", text: "", toolCalls: [{ id: "c1", name: "view_cart", arguments: {} }] },
  { role: "tool", callId: "c1", name: "view_cart", result: { total: 0 }, isError: false },
];

describe("NVIDIA adapter", () => {
  const provider = (baseUrl: string, timeoutMs = 2000) =>
    nvidiaProvider({ apiKey: "secret-key", baseUrl, timeoutMs });
  const chunk = (delta: object, finish_reason: string | null = null) => ({
    model: "served",
    choices: [{ index: 0, delta, finish_reason }],
  });

  it("streams text and reports usage", async () => {
    const { url, seen } = await stub({
      body:
        sse(
          chunk({ role: "assistant", reasoning_content: "hidden" }),
          chunk({ content: "Hel" }),
          chunk({ content: "lo" }),
          chunk({}, "stop"),
          { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } },
        ) + "data: [DONE]\n\n",
    });
    const r = await collect(provider(url));
    expect(r.events.filter((e) => e.type === "text").map((e) => e.delta)).toEqual(["Hel", "lo"]);
    expect(r).toMatchObject({ stop: "complete", message: { text: "Hello", toolCalls: [] } });
    expect(r.report).toMatchObject({ servedModel: "served", inputTokens: 12, outputTokens: 3 });
    expect(seen[0]).toMatchObject({
      url: "/chat/completions",
      headers: { authorization: "Bearer secret-key" },
    });
    expect(seen[0]!.body).toMatchObject({
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
      max_tokens: 100,
      stream: true,
      chat_template_kwargs: { enable_thinking: false },
      tools: [{ type: "function", function: { name: "view_cart", parameters: { type: "object" } } }],
    });
  });
  it("joins tool calls that arrive in pieces, split anywhere", async () => {
    const text = sse(
      chunk({ tool_calls: [{ index: 0, id: "a", function: { name: "add_to_cart", arguments: '{"dish' } }] }),
      chunk({ tool_calls: [{ index: 1, id: "b", function: { name: "view_cart", arguments: "" } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: '_id":"D₹1"}' } }] }),
      chunk({}, "tool_calls"),
    );
    const bytes = Buffer.from(text);
    const cut = bytes.indexOf(Buffer.from("₹")) + 1;
    const { url } = await stub({
      body: [bytes.subarray(0, cut), bytes.subarray(cut)] as unknown as string[],
    });
    expect((await collect(provider(url))).message.toolCalls).toEqual([
      { id: "a", name: "add_to_cart", arguments: { dish_id: "D₹1" } },
      { id: "b", name: "view_cart", arguments: {} },
    ]);
  });
  it("passes broken arguments on as text and never guesses", async () => {
    const { url } = await stub({
      body: sse(
        chunk({ tool_calls: [{ index: 0, id: "a", function: { name: "x", arguments: '{"a":' } }] }),
        chunk({}, "tool_calls"),
      ),
    });
    expect((await collect(provider(url))).message.toolCalls[0]!.arguments).toBe('{"a":');
  });
  it("drops tool calls from an answer that hit the token limit", async () => {
    const { url } = await stub({
      body: sse(
        chunk({ tool_calls: [{ index: 0, id: "a", function: { name: "x", arguments: "{}" } }] }),
        chunk({}, "length"),
      ),
    });
    expect(await collect(provider(url))).toMatchObject({ stop: "length", message: { toolCalls: [] } });
  });
  it("sends tool results in OpenAI's format", async () => {
    const { url, seen } = await stub({ body: sse(chunk({ content: "ok" }, "stop")) });
    await collect(provider(url), ask(conversation));
    expect(seen[0]!.body.messages.slice(1)).toEqual([
      { role: "user", content: "cart?" },
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "c1", type: "function", function: { name: "view_cart", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "c1", content: '{"total":0}' },
    ]);
  });
  it.each([
    [401, "", "auth", null],
    [402, "", "quota_exhausted", null],
    [429, "", "rate_limited", 7000],
    [429, "You have used all your credits", "quota_exhausted", 7000],
    [500, "", "unavailable", null],
    [400, "", "bad_request", null],
  ] as const)("maps HTTP %d %j to %s", async (status, body, kind, retryAfterMs) => {
    const { url } = await stub({ status, body, headers: status === 429 ? { "retry-after": "7" } : {} });
    const error = await failure(collect(provider(url)));
    expect(error).toMatchObject({ kind, retryAfterMs });
    expect(error.message).not.toContain("secret-key");
  });
  it("fails when the stream stops early, hangs or is not JSON", async () => {
    let s = await stub({ body: sse(chunk({ content: "Hel" })) });
    expect((await failure(collect(provider(s.url)))).kind).toBe("unavailable");
    s = await stub({ body: sse(chunk({ content: "Hel" })), hang: true });
    expect((await failure(collect(provider(s.url, 150)))).kind).toBe("timeout");
    s = await stub({ body: "data: {oops\n\n" });
    expect((await failure(collect(provider(s.url)))).kind).toBe("bad_response");
    expect((await failure(collect(provider("http://127.0.0.1:1")))).kind).toBe("unavailable");
  });
});

describe("Gemini adapter", () => {
  const provider = (baseUrl: string) => geminiProvider({ apiKey: "secret-key", baseUrl, timeoutMs: 2000 });
  const chunk = (parts: object[], finishReason?: string) => ({
    modelVersion: "gemini-3.5-flash-lite",
    candidates: [{ content: { role: "model", parts }, ...(finishReason && { finishReason }) }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 2 },
  });

  it("streams text, hides thoughts and reports usage", async () => {
    const { url, seen } = await stub({
      body: sse(
        chunk([{ text: "hmm", thought: true }]),
        chunk([{ text: "Hel" }]),
        chunk([{ text: "lo" }], "STOP"),
      ),
    });
    const r = await collect(provider(url));
    expect(r).toMatchObject({ stop: "complete", message: { text: "Hello" } });
    expect(r.report).toMatchObject({
      servedModel: "gemini-3.5-flash-lite",
      inputTokens: 10,
      outputTokens: 6,
    });
    expect(seen[0]!.url).toBe("/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse");
    expect(seen[0]!.headers["x-goog-api-key"]).toBe("secret-key");
    expect(seen[0]!.body).toMatchObject({
      systemInstruction: { parts: [{ text: "Be brief." }] },
      tools: [{ functionDeclarations: [{ name: "view_cart", parametersJsonSchema: { type: "object" } }] }],
      generationConfig: { maxOutputTokens: 100 },
    });
  });
  it("returns its own parts unchanged, with signatures, next to the matching result", async () => {
    const parts = [
      { functionCall: { id: "g1", name: "view_cart", args: {} }, thoughtSignature: "sig", extra: 1 },
      { functionCall: { id: "g2", name: "view_cart", args: {} } },
    ];
    const { url, seen } = await stub(
      { body: sse(chunk(parts, "STOP")) },
      { body: sse(chunk([{ text: "k" }], "STOP")) },
    );
    const { message, stop } = await collect(provider(url));
    expect(stop).toBe("tool_calls");
    await collect(
      provider(url),
      ask([
        { role: "user", text: "cart?" },
        // Stored as JSON between turns.
        JSON.parse(JSON.stringify(message)) as Message,
        { role: "tool", callId: "g1", name: "view_cart", result: { total: 0 }, isError: false },
        { role: "tool", callId: "g2", name: "view_cart", result: { code: "X" }, isError: true },
      ]),
    );
    expect(seen[1]!.body.contents.slice(1)).toEqual([
      { role: "model", parts },
      {
        role: "user",
        parts: [
          { functionResponse: { id: "g1", name: "view_cart", response: { result: { total: 0 } } } },
          { functionResponse: { id: "g2", name: "view_cart", response: { error: { code: "X" } } } },
        ],
      },
    ]);
  });
  it("can continue a conversation that another provider started", async () => {
    const { url, seen } = await stub({ body: sse(chunk([{ text: "ok" }], "STOP")) });
    await collect(provider(url), ask(conversation));
    expect(seen[0]!.body.contents[1]).toEqual({
      role: "model",
      parts: [
        {
          functionCall: { id: "c1", name: "view_cart", args: {} },
          thoughtSignature: "skip_thought_signature_validator",
        },
      ],
    });
  });
  it.each([
    [429, '{"error":{"details":[{"retryDelay": "31.5s"}]}}', "rate_limited", 31_500],
    [429, '{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}', "quota_exhausted", null],
    [400, '{"error":{"message":"API key not valid"}}', "auth", null],
    [404, "", "bad_request", null],
    [503, "", "unavailable", null],
  ] as const)("maps HTTP %d %j to %s", async (status, body, kind, retryAfterMs) => {
    const { url } = await stub({ status, body });
    expect(await failure(collect(provider(url)))).toMatchObject({ kind, retryAfterMs });
  });
  it("reports blocked and malformed answers", async () => {
    let s = await stub({ body: sse({ promptFeedback: { blockReason: "SAFETY" } }) });
    expect((await collect(provider(s.url))).stop).toBe("blocked");
    s = await stub({ body: sse(chunk([], "MALFORMED_FUNCTION_CALL")) });
    expect((await failure(collect(provider(s.url)))).kind).toBe("bad_response");
  });
});

it.each([nvidiaProvider, geminiProvider])(
  "keeps the key out of errors, also where they are cut off",
  async (create) => {
    const apiKey = "secret-key-0123456789";
    // Without care, the cut at 300 characters would leave half of the key.
    const { url } = await stub({ status: 400, body: `${"x".repeat(285)}${apiKey}` });
    const error = await failure(collect(create({ apiKey, baseUrl: url })));
    expect(error.message).toContain("[key]");
    expect(error.message).not.toContain("secret");
  },
);

describe("limits and fallback", () => {
  const down = new LlmError("fake", "unavailable", "down", 1);
  const limits = { requestsPerMinute: 100, requestsPerDay: 100, retries: 1, maxWaitMs: 50 };
  const run = (script: FakeStep[], change = {}) => {
    const fake = fakeProvider(script);
    return { fake, limited: withLimits(fake, { ...limits, ...change }) };
  };
  it("tries a temporary failure again, but only as often as allowed", async () => {
    const once = run([down, { text: "ok" }]);
    expect((await collect(once.limited)).message.text).toBe("ok");
    const twice = run([down, down, { text: "ok" }]);
    await failure(collect(twice.limited));
    expect(twice.fake.requests).toHaveLength(2);
  });
  it.each(["auth", "quota_exhausted", "bad_request"] as const)("does not repeat after %s", async (kind) => {
    const { fake, limited } = run([new LlmError("fake", kind, "no")]);
    expect((await failure(collect(limited))).kind).toBe(kind);
    expect(fake.requests).toHaveLength(1);
  });
  it("does not wait longer than allowed", async () => {
    const { limited } = run([new LlmError("fake", "rate_limited", "later", 60_000), { text: "ok" }]);
    expect((await failure(collect(limited))).kind).toBe("rate_limited");
  });
  it("stops at its own minute and day limits without calling the provider", async () => {
    const minute = run([{ text: "1" }, { text: "2" }], { requestsPerMinute: 1 });
    await collect(minute.limited);
    expect((await failure(collect(minute.limited))).kind).toBe("rate_limited");
    const day = run([{ text: "1" }, { text: "2" }], { requestsPerDay: 1 });
    await collect(day.limited);
    expect((await failure(collect(day.limited))).kind).toBe("quota_exhausted");
    expect(minute.fake.requests.length + day.fake.requests.length).toBe(2);
  });
  it("asks the next provider with the same messages", async () => {
    const [first, second] = [fakeProvider([down], "a"), fakeProvider([{ text: "ok" }], "b")];
    expect((await collect(withFallback([first, second]), ask(conversation))).report.provider).toBe("b");
    expect(second.requests[0]!.messages).toEqual(conversation);
  });
});

describe("configuration", () => {
  const config = (env: object) => providerFromConfig(llmConfigSchema.parse(env));
  it("is off by default, never picks a provider from a key alone, and needs the matching key", () => {
    expect(config({})).toBeNull();
    expect(config({ LLM_PROVIDER: "", GEMINI_API_KEY: "k" })).toBeNull();
    expect(() => config({ LLM_PROVIDER: "nvidia", GEMINI_API_KEY: "k" })).toThrow("NVIDIA_API_KEY");
    expect(config({ LLM_PROVIDER: "nvidia", NVIDIA_API_KEY: "k" })?.name).toBe("nvidia");
  });
});
