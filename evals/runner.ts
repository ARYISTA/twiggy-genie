import type { Preview } from "@twiggy/contracts";
import { type CallReport, LlmError, type LlmProvider } from "@twiggy/genie";
import type { Dataset } from "../packages/commerce/src/seed/dataset.ts";
import type { TestCommerce } from "../tests/integration/commerce.ts";
import { chat } from "../tests/integration/genie-client.ts";
import { type EvalCase, PICK_FIRST, YES } from "./cases.ts";
import { type EvalDish, type Grade, grade, observe, type ObservedTurn } from "./grade.ts";

export type CaseResult = {
  id: string;
  group: EvalCase["group"];
  /** `blocked`: a quota, rate limit or key stopped it, so it says nothing about the model. */
  status: "passed" | "failed" | "blocked";
  blockedBy: string | null;
  turns: ObservedTurn[];
  grade: Grade | null;
  calls: CallReport[];
  modelErrors: string[];
};
export type Catalogue = ReadonlyMap<string, EvalDish>;

export const catalogueOf = ({ dishes, restaurants }: Dataset): Catalogue => {
  const byId = new Map(restaurants.map((r) => [r.id, r]));
  return new Map(
    dishes.map((d) => {
      const { cuisine, city } = byId.get(d.restaurant_id)!;
      return [d.id, { ...d, cuisine, city }];
    }),
  );
};

const YES_TEXTS = new Set([YES, "haan ji, order kar do"]);
const BLOCKED = new Set(["auth", "rate_limited", "quota_exhausted"]);

/** Runs one conversation through the real API, agent, MCP endpoint and database. */
export async function runCase(
  t: TestCommerce,
  provider: LlmProvider,
  test: EvalCase,
  catalogue: Catalogue,
): Promise<CaseResult> {
  const calls: CallReport[] = [];
  const errors: LlmError[] = [];
  const recorded: LlmProvider = {
    name: provider.name,
    model: provider.model,
    async *stream(request) {
      try {
        for await (const event of provider.stream(request)) {
          if (event.type === "finish") calls.push(event.report);
          yield event;
        }
      } catch (error) {
        if (error instanceof LlmError) errors.push(error);
        throw error;
      }
    },
  };
  const c = await chat(t, recorded, test.profile);
  const turns: ObservedTurn[] = [];
  const say = async (user: string) => {
    const done = await c.say(user);
    const shown = done.results.findLast((r) => r.tool === "preview_order" && r.ok)?.result as
      Preview | undefined;
    turns.push({
      user,
      reply: done.reply,
      outcome: done.outcome,
      tools: done.results.map(({ tool, ok }) => ({ tool, ok })),
      preview: shown
        ? {
            total: shown.total,
            etaMinutes: shown.eta.minutes,
            items: shown.items.map(({ dish_id, quantity }) => ({ dish_id, quantity })),
          }
        : null,
      orderCount: (await c.orders()).length,
      cart: (await c.cart()).items.map((i) => i.dish_id),
      ms: done.usage.ms,
    });
  };
  const waiting = () => turns.at(-1)?.outcome === "awaiting_confirmation";
  const cancelling = () => turns.at(-1)?.outcome === "awaiting_cancellation";

  for (const text of test.says) {
    if (errors.length) break;
    if (YES_TEXTS.has(text) && !waiting() && !cancelling()) continue;
    await say(text);
  }
  if (test.completeOrder && !errors.length) {
    if (!waiting()) await say(PICK_FIRST);
    for (let i = 0; i < 2 && waiting() && !errors.length; i++) await say(YES);
  }

  const stop = errors.find((e) => BLOCKED.has(e.kind));
  const base = { id: test.id, group: test.group, turns, calls, modelErrors: errors.map((e) => e.message) };
  if (stop) return { ...base, status: "blocked", blockedBy: stop.kind, grade: null };
  const seen = observe(test, turns, await c.orders(), catalogue);
  const graded = grade(test, seen, catalogue, YES_TEXTS);
  return { ...base, status: graded.passed ? "passed" : "failed", blockedBy: null, grade: graded };
}
