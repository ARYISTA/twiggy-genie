import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CallRecord,
  type FakeStep,
  fakeProvider,
  llmConfigSchema,
  LlmError,
  type LlmErrorKind,
  type LlmEvent,
  type LlmProvider,
  type LlmRequest,
  providerFromConfig,
  withFallback,
  withLimits,
} from "../../packages/genie/src/index.ts";
import { retryAfter } from "../../packages/genie/src/llm/http.ts";
import { backoff } from "../../packages/genie/src/llm/limits.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const OK = { text: "ok" };
const fail = (kind: LlmErrorKind, retryAfterMs: number | null = null) =>
  new LlmError("nvidia", kind, "secret words of the user", retryAfterMs);
const request = (change: Partial<LlmRequest> = {}): LlmRequest => ({
  system: "",
  messages: [{ role: "user", text: "hi" }],
  tools: [],
  maxOutputTokens: 10,
  ...change,
});
async function ask(provider: LlmProvider, r = request()) {
  const events: LlmEvent[] = [];
  for await (const e of provider.stream(r)) events.push(e);
  const last = events.at(-1);
  return { events, by: last?.type === "finish" ? last.report.provider : null };
}
function pair(first: FakeStep[], second: FakeStep[]) {
  const [nvidia, gemini] = [fakeProvider(first, "nvidia"), fakeProvider(second, "gemini")];
  const records: CallRecord[] = [];
  const router = withFallback([nvidia, gemini], {
    breaker: { failures: 2, recoveryMs: 1000 },
    record: (r) => records.push(r),
  });
  const circuit = () => router.health()[0]!.circuit;
  return { nvidia, gemini, router, records, circuit };
}

describe("the circuit breaker", () => {
  it("leaves a failing provider alone, tries it once after the pause, and uses it again", async () => {
    const { nvidia, router, records, circuit } = pair(
      [fail("unavailable"), fail("timeout"), OK, OK],
      [OK, OK, OK],
    );
    expect((await ask(router)).by).toBe("gemini");
    expect(circuit()).toBe("closed");
    await ask(router);
    expect(circuit()).toBe("open");
    // Not asked at all now, so nobody waits for it.
    expect((await ask(router)).by).toBe("gemini");
    expect(nvidia.requests).toHaveLength(2);
    expect(records.at(-1)).toMatchObject({ fallback_from: "nvidia", fallback_reason: "circuit_open" });
    vi.advanceTimersByTime(1000);
    expect(circuit()).toBe("half_open");
    expect((await ask(router)).by).toBe("nvidia");
    expect(circuit()).toBe("closed");
  });
  it("waits twice as long after a failed trial", async () => {
    const down = fail("unavailable");
    const { nvidia, router, circuit } = pair(
      [down, down, down],
      Array.from({ length: 5 }, () => OK),
    );
    await ask(router);
    await ask(router);
    vi.advanceTimersByTime(1000);
    await ask(router);
    vi.advanceTimersByTime(1999);
    expect(circuit()).toBe("open");
    vi.advanceTimersByTime(1);
    expect(circuit()).toBe("half_open");
    expect(nvidia.requests).toHaveLength(3);
  });
  it("sends one trial, while everyone else goes on with the other provider", async () => {
    const down = fail("unavailable");
    const { nvidia, router } = pair([down, down, OK], [OK, OK, OK]);
    await ask(router);
    await ask(router);
    vi.advanceTimersByTime(1000);
    const both = await Promise.all([ask(router), ask(router)]);
    expect(both.map((r) => r.by).sort()).toEqual(["gemini", "nvidia"]);
    expect(nvidia.requests).toHaveLength(3);
  });
  it("respects the pause that the provider asks for", async () => {
    const { router, circuit } = pair([fail("rate_limited", 5000)], [OK]);
    await ask(router);
    vi.advanceTimersByTime(4999);
    expect(circuit()).toBe("open");
    vi.advanceTimersByTime(1);
    expect(circuit()).toBe("half_open");
  });
  it.each(["auth", "quota_exhausted"] as const)("opens at once after %s", async (kind) => {
    const { router, circuit } = pair([fail(kind)], [OK]);
    expect((await ask(router)).by).toBe("gemini");
    vi.advanceTimersByTime(60_000);
    expect(circuit()).toBe("open");
  });
  it("does not blame the provider for a bad request or a turn that ended", async () => {
    const bad = fail("bad_request");
    const { router, circuit } = pair([bad, bad, bad], [OK, OK, OK]);
    for (let i = 0; i < 3; i++) await ask(router);
    expect(circuit()).toBe("closed");
    const ended = pair([fail("timeout"), fail("timeout")], [OK]);
    const r = request({ signal: AbortSignal.abort() });
    await expect(ask(ended.router, r)).rejects.toMatchObject({ kind: "timeout" });
    await expect(ask(ended.router, r)).rejects.toMatchObject({ kind: "timeout" });
    expect(ended.circuit()).toBe("closed");
    expect(ended.gemini.requests).toHaveLength(0);
  });
  it("does not blame the provider when this server's own limit is reached", async () => {
    const nvidia = fakeProvider([OK, OK], "nvidia");
    const limited = withLimits(nvidia, {
      requestsPerMinute: 1,
      requestsPerDay: 100,
      retries: 1,
      maxWaitMs: 0,
    });
    const router = withFallback([limited, fakeProvider([OK, OK, OK, OK], "gemini")]);
    expect((await ask(router)).by).toBe("nvidia");
    for (let i = 0; i < 4; i++) expect((await ask(router)).by).toBe("gemini");
    expect(router.health()[0]!.circuit).toBe("closed");
    expect(nvidia.requests).toHaveLength(1);
  });
});

describe("one user message", () => {
  it("stays with the provider that took over", async () => {
    const { nvidia, router } = pair([fail("unavailable"), OK], [OK, OK]);
    const gaveUp: LlmRequest["gaveUp"] = new Map();
    expect((await ask(router, request({ gaveUp }))).by).toBe("gemini");
    expect((await ask(router, request({ gaveUp }))).by).toBe("gemini");
    expect(nvidia.requests).toHaveLength(1);
    // The next message starts with the default again.
    expect((await ask(router)).by).toBe("nvidia");
  });
  it("goes back to the first when the second fails too", async () => {
    const { router } = pair([fail("unavailable"), OK], [OK, fail("unavailable")]);
    const gaveUp: LlmRequest["gaveUp"] = new Map();
    await ask(router, request({ gaveUp }));
    expect((await ask(router, request({ gaveUp }))).by).toBe("nvidia");
  });
});

it("drops a half answer before another provider begins", async () => {
  const torn: LlmProvider = {
    name: "nvidia",
    model: "m",
    // eslint-disable-next-line @typescript-eslint/require-await
    async *stream() {
      yield { type: "text", delta: "Half an ans" };
      throw fail("unavailable");
    },
  };
  const { events } = await ask(withFallback([torn, fakeProvider([OK], "gemini")]));
  expect(events.map((e) => e.type)).toEqual(["text", "restart", "text", "finish"]);
});

it("records each call without any text, and counts for each provider", async () => {
  const { router, records } = pair([fail("rate_limited"), OK], [OK]);
  await ask(router);
  await ask(router);
  expect(records).toMatchObject([
    { provider: "nvidia", ok: false, error: "rate_limited", retries: 0, circuit: "closed" },
    { provider: "gemini", ok: true, fallback_from: "nvidia", fallback_reason: "rate_limited" },
    { provider: "nvidia", ok: true },
  ]);
  expect(records[2]).not.toHaveProperty("fallback_from");
  expect(JSON.stringify([records, router.health()])).not.toContain("secret words");
  expect(router.health()).toMatchObject([
    { provider: "nvidia", calls: 1, failures: 1, fallbacks: 0 },
    { provider: "gemini", calls: 1, failures: 0, fallbacks: 1 },
  ]);
});

describe("an answer without any use", () => {
  /** Says something and is then stopped by the provider's own filter. */
  const blocked: LlmProvider = {
    ...fakeProvider([], "nvidia"),
    async *stream(r) {
      for await (const e of fakeProvider([{ text: "Half an ans" }], "nvidia").stream(r))
        yield e.type === "finish" ? { ...e, stop: "blocked" } : e;
    },
  };
  it.each([[{ text: "" }], [{ text: " \n" }]])("goes to the other provider after %j", async (empty) => {
    const { router, records, circuit } = pair([empty, empty, empty], [OK, OK, OK]);
    for (let i = 0; i < 3; i++) expect((await ask(router)).by).toBe("gemini");
    expect(records.slice(0, 2)).toMatchObject([
      { provider: "nvidia", ok: false, error: "bad_response" },
      { provider: "gemini", ok: true, fallback_from: "nvidia", fallback_reason: "bad_response" },
    ]);
    expect(router.health()[0]).toMatchObject({ calls: 0, failures: 3 });
    // The provider works, so it is asked again for the next message.
    expect(circuit()).toBe("closed");
  });
  it("goes to the other provider after a blocked one, and drops its text", async () => {
    const { events, by } = await ask(withFallback([blocked, fakeProvider([OK], "gemini")]));
    expect(by).toBe("gemini");
    expect(events.map((e) => e.type)).toEqual(["text", "text", "text", "restart", "text", "finish"]);
  });
  it("fails when nobody has a better one", async () => {
    await expect(ask(pair([{ text: "" }], [{ text: "" }]).router)).rejects.toMatchObject({
      provider: "gemini",
      kind: "bad_response",
    });
  });
  it("accepts a tool call without text", async () => {
    const { router, gemini } = pair([{ calls: [{ name: "view_cart" }] }], []);
    expect((await ask(router)).by).toBe("nvidia");
    expect(gemini.requests).toHaveLength(0);
  });
});

describe("waiting", () => {
  it("doubles, with a random part", () => {
    expect([0, 1, 2].map((n) => backoff(n, 0))).toEqual([500, 1000, 2000]);
    expect(backoff(0, 0.999)).toBeLessThan(1000);
  });
  it("reads Retry-After as seconds and as a date", () => {
    const now = Date.parse("2026-12-25T10:00:00Z");
    expect(retryAfter("7", now)).toBe(7000);
    expect(retryAfter("Fri, 25 Dec 2026 10:00:30 GMT", now)).toBe(30_000);
    expect(retryAfter("Fri, 25 Dec 2026 09:00:00 GMT", now)).toBe(0);
    expect([retryAfter(null, now), retryAfter("soon", now)]).toEqual([null, null]);
  });
});

describe("configuration of the fallback", () => {
  const config = (env: object, warn = vi.fn()) =>
    providerFromConfig(llmConfigSchema.parse({ LLM_PROVIDER: "nvidia", NVIDIA_API_KEY: "k", ...env }), {
      warn,
    });
  const names = (env: object) =>
    config(env)!
      .health()
      .map((p) => p.provider);
  it("asks NVIDIA first and Gemini second, and only when that is set", () => {
    expect(names({ LLM_FALLBACK_PROVIDER: "gemini", GEMINI_API_KEY: "g" })).toEqual(["nvidia", "gemini"]);
    expect(names({ GEMINI_API_KEY: "g" })).toEqual(["nvidia"]);
    expect(names({ LLM_FALLBACK_PROVIDER: "nvidia" })).toEqual(["nvidia"]);
  });
  it("starts without a fallback when only its key is missing, and says so", () => {
    const warn = vi.fn();
    expect(config({ LLM_FALLBACK_PROVIDER: "gemini" }, warn)!.health()).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("GEMINI_API_KEY"));
  });
});
