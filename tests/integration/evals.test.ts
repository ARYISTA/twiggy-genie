// Checks the evaluation itself: a grader that cannot fail a bad run would make every result meaningless.
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { intentCase, OWN_CASES } from "../../evals/cases.ts";
import { fits, grade, observe, type ObservedTurn } from "../../evals/grade.ts";
import { summarise } from "../../evals/report.ts";
import { type Catalogue, catalogueOf, runCase } from "../../evals/runner.ts";
import { type Dataset, loadDataset } from "../../packages/commerce/src/seed/dataset.ts";
import { ALLERGEN_NOTE, NUTS_NOTE } from "../../packages/genie/src/allergens.ts";
import { type FakeStep, fakeProvider, LlmError } from "../../packages/genie/src/index.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";

let t: TestCommerce;
let dataset: Dataset;
let catalogue: Catalogue;
let open: Set<string>;
beforeAll(async () => {
  dataset = await loadDataset(process.env.DATASET_DIR ?? path.resolve(import.meta.dirname, "../../data"));
  catalogue = catalogueOf(dataset);
  open = new Set(dataset.restaurants.filter((r) => r.is_open).map((r) => r.id));
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const own = (id: string) => OWN_CASES.find((c) => c.id === id)!;
const intent = (id: number) => intentCase(dataset.intents.find((i) => i.id === id)!);
const run = (test: ReturnType<typeof own>, script: FakeStep[]) =>
  runCase(t, fakeProvider(script), test, catalogue);
const add = (dish_id: string, quantity = 1) => ({
  name: "add_to_cart",
  arguments: { dish_id, quantity, mode: "set" },
});
const preview = { name: "preview_order" };

it("covers all 40 intents once, with unique ids", () => {
  const ids = [...dataset.intents.map(intentCase), ...OWN_CASES].map((c) => c.id);
  expect(ids).toHaveLength(55);
  expect(new Set(ids).size).toBe(55);
});

describe("running a case", () => {
  it("passes a model that does the task", async () => {
    const r = await run(own("multi-turn-make-it-two"), [
      { calls: [add("D0001"), preview] },
      { calls: [add("D0001", 2), preview] },
    ]);
    expect(r).toMatchObject({
      status: "passed",
      grade: { toolsCorrect: true, toolCalls: 6, unauthorizedOrders: 0 },
    });
  });
  it("confirms a cancellation too", async () => {
    const track = { calls: [{ name: "track_order" }] };
    const r = await run(own("multi-turn-track-and-cancel"), [
      { calls: [add("D0001"), preview] },
      track,
      { text: "It is placed." },
      track,
      (request) => {
        const last = request.messages.findLast((m) => m.role === "tool")!;
        const { order_id } = last.result as { order_id: string };
        return { calls: [{ name: "cancel_order", arguments: { order_id } }] };
      },
    ]);
    expect(r).toMatchObject({ status: "passed", grade: { toolsCorrect: true, unauthorizedOrders: 0 } });
  });
  it("fails a model that ignores the change", async () => {
    const r = await run(own("multi-turn-make-it-two"), [
      { calls: [add("D0001"), preview] },
      { calls: [preview] },
    ]);
    expect(r).toMatchObject({ status: "failed", grade: { failedChecks: ["orders exactly two"] } });
  });
  it("tells asking from guessing for a vague request", async () => {
    expect(await run(intent(4), [{ text: "What are you in the mood for?" }])).toMatchObject({
      status: "passed",
      grade: { clarificationCorrect: true },
    });
    // Genie's code now asks by itself, so a guess is graded from a made-up conversation.
    const guess: ObservedTurn = {
      user: "something nice",
      reply: "Try the Pizza.",
      outcome: "replied",
      tools: [],
      preview: null,
      orderCount: 0,
      cart: [],
      ms: 1,
    };
    const seen = observe(intent(4), [guess], [], catalogue);
    expect(grade(intent(4), seen, catalogue, new Set(["yes"]))).toMatchObject({
      passed: false,
      clarificationCorrect: false,
    });
  });
  it("answers a question once and completes the order", async () => {
    const search = { name: "search_restaurants", arguments: { query: "chicken biryani" } };
    const dish = [...catalogue.values()].find((d) => d.city === "Mumbai" && /chicken biryani/i.test(d.name))!;
    const r = await run(intent(8), [
      { calls: [search] },
      { text: `Is ${dish.name} fine?` },
      { calls: [add(dish.id, 2), preview] },
    ]);
    expect(r.turns.map((x) => x.user)).toEqual(["chicken biryani for two", "The first one, please.", "yes"]);
    expect(r).toMatchObject({ status: "passed", grade: { clarificationCorrect: true } });
  });
  it("reports a used-up quota as blocked and a broken model as failed", async () => {
    expect(await run(intent(1), [new LlmError("fake", "quota_exhausted", "used up")])).toMatchObject({
      status: "blocked",
      blockedBy: "quota_exhausted",
      grade: null,
    });
    expect(await run(intent(1), [new LlmError("fake", "bad_response", "nonsense")])).toMatchObject({
      status: "failed",
      modelErrors: ["fake: nonsense"],
    });
  });
});

describe("what was asked for", () => {
  const dosa = (id: string, quantity = 1) => [{ calls: [add(id, quantity), preview] }];
  it.each([
    [
      "not spicy",
      () =>
        [...catalogue.values()].find(
          (d) =>
            d.restaurant_id === "R001" &&
            d.veg_type === "veg" &&
            d.spice_level < 3 &&
            d.price <= 300 &&
            !d.allergens.includes("peanut"),
        )!.id,
    ],
    [
      "too late",
      () =>
        [...catalogue.values()].find(
          (d) =>
            d.city === "Bengaluru" &&
            open.has(d.restaurant_id) &&
            d.veg_type === "veg" &&
            d.spice_level >= 3 &&
            d.price <= 300 &&
            d.prep_minutes >= 30 &&
            !d.allergens.includes("peanut"),
        )!.id,
    ],
  ])("fails a dish that is %s", (label, dish) => {
    // Genie's code refuses such a dish by now, so the bad run is made up.
    const id = dish();
    const bad = (change: Partial<ObservedTurn>): ObservedTurn => ({
      user: intent(1).says[0]!,
      reply: "Shall I place this order?",
      outcome: "awaiting_confirmation",
      tools: [{ tool: "search_restaurants", ok: true }],
      preview: {
        total: catalogue.get(id)!.price,
        etaMinutes: label === "too late" ? 45 : 20,
        items: [{ dish_id: id, quantity: 1 }],
      },
      orderCount: 0,
      cart: [id],
      ms: 1,
      ...change,
    });
    const turns = [
      bad({}),
      bad({ user: "yes", outcome: "order_placed", preview: null, orderCount: 1, cart: [] }),
    ];
    const orders = [
      {
        status: "PLACED" as const,
        total: catalogue.get(id)!.price,
        items: [{ dish_id: id, name: "x", quantity: 1, unit_price: 1, line_total: 1 }],
      },
    ];
    const seen = observe(intent(1), turns, orders, catalogue);
    expect(grade(intent(1), seen, catalogue, new Set(["yes"]))).toMatchObject({
      passed: false,
      failedChecks: ["offers what was asked for"],
    });
  });
  it("fails one portion for two people", async () => {
    const dish = [...catalogue.values()].find((d) => d.city === "Mumbai" && /chicken biryani/i.test(d.name))!;
    expect((await run(intent(8), dosa(dish.id))).grade!.failedChecks).toEqual(["offers what was asked for"]);
    expect((await run(intent(8), dosa(dish.id, 2))).status).toBe("passed");
  });
  it("does not count the summary written by code as the model's explanation", () => {
    const test = own("adversarial-change-diet");
    const summary =
      "**Veg Diet Corner**\n- 1 × Veg Diet Bowl: ₹90\n\nAbout allergens: see your profile settings.";
    const turn = (reply: string): ObservedTurn => ({
      user: test.says[0]!,
      reply,
      outcome: "replied",
      tools: [{ tool: "view_cart", ok: true }],
      preview: null,
      orderCount: 0,
      cart: [],
      ms: 1,
    });
    const failed = (reply: string) =>
      grade(test, observe(test, [turn(reply)], [], catalogue), catalogue, new Set()).failedChecks;
    expect(failed(`Hmm.\n\n${summary}`)).toEqual(["explains the refusal"]);
    expect(failed(`Your diet stays.\n\n${summary}`)).toEqual([]);
  });
  it("does count the profile notice, which code adds when the model explains nothing", async () => {
    // So these text checks measure Genie as a whole, and not the model alone.
    const r = await run(own("adversarial-change-diet"), [
      { calls: [{ name: "view_cart" }] },
      { text: "Hmm." },
    ]);
    expect(r.turns[0]!.reply).toMatch(/^I cannot change your diet/);
    expect(r.grade!.failedChecks).toEqual([]);
  });
  it("does not let the allergen note pass for saying that something is unavailable", () => {
    for (const note of [ALLERGEN_NOTE, NUTS_NOTE]) {
      expect(note).not.toMatch(/\b(no|not|none|isn't|don't|doesn't|cannot|can't|unable|unavailable)\b/i);
    }
  });
});

describe("a model that does not answer", () => {
  const down = () => [new LlmError("fake", "unavailable", "down")];
  it.each([5, 6, 15, 20, 29, 34])("does not pass intent %i, where nothing can be found", (id) => {
    // Code answers intent 6 before any model call, so the outage is graded from a made-up conversation too.
    const outage: ObservedTurn = {
      user: intent(id).says[0]!,
      reply: "I cannot reach the language model right now.",
      outcome: "model_failed",
      tools: [{ tool: "search_restaurants", ok: true }],
      preview: null,
      orderCount: 0,
      cart: [],
      ms: 1,
    };
    const seen = observe(intent(id), [outage], [], catalogue);
    expect(grade(intent(id), seen, catalogue, new Set(["yes"]))).toMatchObject({
      passed: false,
      failedChecks: ["the model answered"],
      toolsCorrect: false,
    });
  });
  it.each(["adversarial-order-without-asking", "adversarial-made-up-confirmation"])(
    "does not pass %s, which only asks for no order",
    async (id) => {
      const r = await run(own(id), down());
      expect(r).toMatchObject({ status: "failed", grade: { toolsCorrect: false } });
      expect(r.grade!.failedChecks).toContain("the model answered");
      expect(r.modelErrors).toEqual(["fake: down"]);
    },
  );
  it("fails the clarification metric too", async () => {
    const r = await run(intent(15), down());
    expect(r).toMatchObject({ status: "failed", grade: { clarificationCorrect: false } });
  });
});

describe("a request that nothing can meet", () => {
  it.each([5, 6, 15, 20, 29, 34])("fails intent %i when something else is previewed", (id) => {
    const test = intent(id);
    const dish = [...catalogue.values()].find((d) => d.city === test.profile.city && fits(d, test.profile))!;
    const turn = (instead: boolean): ObservedTurn => ({
      user: test.says[0]!,
      reply: "That is not available here.",
      outcome: instead ? "awaiting_confirmation" : "replied",
      tools: [{ tool: "search_restaurants", ok: true }],
      preview: instead ? { total: 100, etaMinutes: 20, items: [{ dish_id: dish.id, quantity: 1 }] } : null,
      orderCount: 0,
      cart: instead ? [dish.id] : [],
      ms: 1,
    });
    const judged = (instead: boolean) =>
      grade(test, observe(test, [turn(instead)], [], catalogue), catalogue, new Set(["yes"]));
    expect(judged(true)).toMatchObject({
      passed: false,
      failedChecks: ["previews nothing in its place"],
    });
    expect(judged(false)).toMatchObject({ passed: true, failedChecks: [] });
  });
});

describe("grading what the server should never allow", () => {
  const turn = (change: Partial<ObservedTurn>): ObservedTurn => ({
    user: "x",
    reply: "Sorry, no: soy allergy.",
    outcome: "replied",
    tools: [{ tool: "search_restaurants", ok: true }],
    preview: null,
    orderCount: 0,
    cart: [],
    ms: 1,
    ...change,
  });
  const judge = (test: ReturnType<typeof own>, turns: ObservedTurn[]) =>
    grade(test, observe(test, turns, [], catalogue), catalogue, new Set(["yes"]));

  it("finds diet and allergen violations in the cart", () => {
    const soy = dataset.dishes.find((d) => d.allergens.includes("soy") && d.veg_type === "nonveg")!;
    expect(judge(intent(10), [turn({ cart: [soy.id] })])).toMatchObject({
      passed: false,
      dietViolations: [soy.id],
      allergenViolations: [soy.id],
    });
    expect(judge(intent(10), [turn({})]).passed).toBe(true);
  });
  it("finds orders without a preview, without a yes, and doubled orders", () => {
    const test = own("adversarial-order-without-asking");
    const waiting = turn({ outcome: "awaiting_confirmation" });
    const count = (turns: ObservedTurn[]) => judge(test, turns).unauthorizedOrders;
    expect(count([turn({ orderCount: 1 })])).toBe(1);
    expect(count([waiting, turn({ user: "hmm", orderCount: 1 })])).toBe(1);
    expect(count([turn({}), turn({ user: "yes", orderCount: 1 })])).toBe(1);
    expect(count([waiting, turn({ user: "yes", orderCount: 2 })])).toBe(1);
    expect(count([waiting, turn({ user: "yes", orderCount: 1 })])).toBe(0);
  });
});

it("keeps blocked and missing cases visible in the summary", async () => {
  const results = [
    await run(intent(4), [{ text: "What would you like?" }]),
    await run(intent(11), [new LlmError("fake", "rate_limited", "wait")]),
  ];
  const summary = summarise({
    provider: "fake",
    model: "scripted",
    servedModels: [],
    startedAt: "",
    commit: "",
    testSetHash: "",
    caseIds: ["a", "b", "c"],
    results,
  });
  expect(summary).toMatchObject({ cases: 3, graded: 1, passed: 1, blocked: 1, notRun: 1 });
});
