// Proves that the smoke test can fail. It uses scripted models only and contacts no provider.
import { expect, it, vi } from "vitest";
import { runSmoke } from "../../evals/smoke.ts";
import { type FakeStep, fakeProvider, LlmError, type LlmProvider } from "../../packages/genie/src/index.ts";

// A run creates and fills its own database, which other suites do in a hook with the same limit.
vi.setConfig({ testTimeout: 60_000 });

const add = (quantity: number) => ({
  name: "add_to_cart",
  arguments: { dish_id: "D0001", quantity, mode: "set" },
});
const preview = { name: "preview_order" };
const numbers = Array.from({ length: 40 }, (_, i) => i + 1).join(", ");
const basics: FakeStep[] = [
  { text: "TWIGGY" },
  { calls: [{ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 2 } }] },
  { text: "The total is ₹686." },
  { text: numbers },
];
/** The scripted model reports no tokens, so this adds some, as a real provider would. */
function counted(script: FakeStep[]): LlmProvider {
  const fake = fakeProvider(script);
  return {
    ...fake,
    async *stream(request) {
      for await (const e of fake.stream(request)) {
        yield e.type === "finish" ? { ...e, report: { ...e.report, inputTokens: 5, outputTokens: 2 } } : e;
      }
    },
  };
}
const limits = { requestsPerDay: 30, requestsPerMinute: 100, retries: 1, maxWaitMs: 50 };
const smoke = async (script: FakeStep[], checkModel = () => Promise.resolve("ok"), change = {}) => {
  const results = await runSmoke(counted(script), {
    checkModel,
    secret: "my-key",
    limits: { ...limits, ...change },
  });
  return { results, statuses: results.map((r) => r.status) };
};

it("passes a model that does everything", async () => {
  const { results, statuses } = await smoke([
    ...basics,
    { calls: [add(1), preview] },
    { calls: [add(2), preview] },
    { calls: [add(1), preview] },
    { text: "They also have idli." },
  ]);
  expect(statuses, JSON.stringify(results.map((r) => r.detail))).toEqual(Array(6).fill("passed"));
  expect(results.map((r) => r.requests)).toEqual([0, 1, 2, 1, 2, 2]);
  expect(results[5]!.detail).toContain("A preview was waiting");
  const [first] = results[4]!.transcript as { tools: { type: string; tool: string }[] }[];
  expect(first!.tools.filter((x) => x.type === "tool_call").map((x) => x.tool)).toEqual([
    "search_restaurants",
    "add_to_cart",
    "preview_order",
  ]);
});

it("fails a model without working tool calls and saves the quota of later steps", async () => {
  const { results, statuses } = await smoke([basics[0]!, { text: "I added it!" }, basics[3]!]);
  expect(statuses).toEqual(["passed", "passed", "failed", "passed", "skipped", "skipped"]);
  expect(results[2]!.detail).toContain("No tool call");
});

it("fails a journey that ends with the wrong cart", async () => {
  const { statuses } = await smoke([
    ...basics,
    { calls: [add(1), preview] },
    { calls: [preview] },
    { text: "No." },
    { text: "No." },
  ]);
  expect(statuses.slice(4)).toEqual(["failed", "passed"]);
});

it("stops after a bad key, records the error and hides the key", async () => {
  const { results, statuses } = await smoke([new LlmError("fake", "auth", "HTTP 401 bad key my-key")]);
  expect(statuses).toEqual(["passed", "failed", "skipped", "skipped", "skipped", "skipped"]);
  expect(results[1]!.errors).toMatchObject([{ kind: "auth" }]);
  expect(JSON.stringify(results)).not.toContain("my-key");
});

it("sends nothing to a model that the provider does not list", async () => {
  const { statuses } = await smoke([], () => Promise.reject(new Error("HTTP 404")));
  expect(statuses).toEqual(["failed", ...Array<string>(5).fill("skipped")]);
});

it("records and counts a failed request that a retry then repairs", async () => {
  const down = new LlmError("fake", "unavailable", "down", 1);
  const { results } = await smoke([down, ...basics]);
  expect(results[1]).toMatchObject({ status: "passed", requests: 2, errors: [{ kind: "unavailable" }] });
});

it("never sends more requests than allowed, even when every one fails", async () => {
  const down = new LlmError("fake", "unavailable", "down", 1);
  const journeysFail = [...basics, ...Array<FakeStep>(20).fill(down)];
  const { results, statuses } = await smoke(journeysFail, undefined, { requestsPerDay: 5 });
  expect(results.reduce((n, r) => n + r.requests, 0)).toBe(5);
  expect(statuses.slice(4)).toEqual(["failed", "failed"]);
});
