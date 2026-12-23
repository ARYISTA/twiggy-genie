import type { GenieEvent, Preview, TraceEntry } from "@twiggy/contracts";
import type { schema } from "@twiggy/commerce";
import { compact, withoutConfirmationIds } from "./compact.ts";
import { foodsToAvoid, isConsent, spendingLimit, wantsToCancel } from "./language.ts";
import {
  type AssistantMessage,
  type CallReport,
  LlmError,
  type LlmProvider,
  type Message,
  type ToolCall,
} from "./llm/types.ts";
import { type AgentProfile, systemPrompt } from "./prompt.ts";
import type { ToolOutcome, ToolSession } from "./tools.ts";

export type AgentLimits = { maxSteps: number; maxOutputTokens: number; turnTimeoutMs: number };
export const DEFAULT_LIMITS: AgentLimits = { maxSteps: 8, maxOutputTokens: 1024, turnTimeoutMs: 120_000 };

export type Turn = {
  provider: LlmProvider;
  tools: ToolSession;
  profile: AgentProfile;
  history: readonly Message[];
  state: schema.ConversationState;
  text: string;
  limits?: AgentLimits;
  emit?: (event: GenieEvent) => void;
};
type Outcome = Extract<GenieEvent, { type: "done" }>["outcome"];
export type TurnResult = {
  outcome: Outcome;
  reply: string;
  state: schema.ConversationState;
  messages: Message[];
  trace: TraceEntry[];
  calls: CallReport[];
  /** Set when the outcome is `model_failed`. */
  failure: LlmError | null;
};

const SEARCH_LIMIT = 5;
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const refuse = (message: string): ToolOutcome => ({
  ok: false,
  error: { code: "NOT_ALLOWED", message },
  ms: 0,
});
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const lower = (a: unknown, b: number | null) =>
  typeof a === "number" ? Math.min(a, b ?? a) : (b ?? undefined);

/** Written by code from the server's preview, so the user always sees the real items and total. */
function previewText(p: Preview, final: boolean, withAddress: boolean): string {
  const lines = p.items.map((i) => `- ${i.quantity} × ${i.name}: ${rupees(i.line_total)}`);
  const ask = final
    ? `This order is above ₹2,000, so please confirm once more. Reply **yes** to place it for ${rupees(p.total)}.`
    : `Shall I place this order? Reply **yes** to confirm.${
        p.needs_additional_confirmation ? " It is above ₹2,000, so I will then ask you once more." : ""
      }`;
  return [
    `**${p.restaurant.name}**`,
    ...lines,
    `**Total: ${rupees(p.total)}**`,
    `${withAddress ? `Deliver to: ${p.address.label}, ${p.address.line}, ${p.address.city}. ` : ""}About ${p.eta.minutes} minutes (simulated).`,
    "",
    ask,
  ].join("\n");
}

/**
 * Answers one user message. The model chooses tools and words. Code decides everything that must not depend on a
 * model: it holds the confirmation id, recognises consent, and applies the user's limits to every tool call.
 */
export async function runTurn(turn: Turn): Promise<TurnResult> {
  const { tools, text } = turn;
  const limits = turn.limits ?? DEFAULT_LIMITS;
  const emit = turn.emit ?? (() => {});
  const { pending } = turn.state;
  const state: schema.ConversationState = {
    // Whatever happens next, this preview cannot be confirmed by a later message.
    pending: null,
    spendingLimit: spendingLimit(text) ?? turn.state.spendingLimit,
    avoid: [...new Set([...turn.state.avoid, ...foodsToAvoid(text)])],
  };
  const messages: Message[] = [{ role: "user", text }];
  const trace: TraceEntry[] = [];
  const calls: CallReport[] = [];
  const finish = (
    outcome: Outcome,
    reply: string,
    { remember = reply, failure = null }: { remember?: string; failure?: LlmError | null } = {},
  ): TurnResult => {
    const last = messages.at(-1);
    // A reply written by code is stored too, so the model knows in the next turn what the user saw.
    if (last?.role !== "assistant" || last.toolCalls.length || outcome !== "replied") {
      messages.push({ role: "assistant", text: remember, toolCalls: [] });
    }
    return { outcome, reply, state, messages, trace, calls, failure };
  };
  const callTool = async (tool: string, args: Record<string, unknown>) => {
    const shown = withoutConfirmationIds(args);
    emit({ type: "tool_call", tool, arguments: shown });
    const outcome = await tools.call(tool, args);
    record(tool, shown, outcome);
    return outcome;
  };
  const record = (tool: string, shown: unknown, outcome: ToolOutcome) => {
    const result = outcome.ok ? withoutConfirmationIds(outcome.result) : { error: outcome.error };
    const entry = { tool, ok: outcome.ok, result, ms: outcome.ms };
    trace.push({ ...entry, arguments: shown });
    emit({ type: "tool_result", ...entry });
  };
  const awaitYes = (preview: Preview, final: boolean, before = "") => {
    state.pending = { confirmationId: preview.confirmation_id, total: preview.total };
    const text = (withAddress: boolean) =>
      [before.trim(), previewText(preview, final, withAddress)].filter(Boolean).join("\n\n");
    // The street address is for the user only. It is not sent to the model's provider.
    return finish("awaiting_confirmation", text(true), { remember: text(false) });
  };

  if (pending && isConsent(text)) {
    // Sent once and never repeated: a lost answer could belong to an order that exists.
    const placed = await callTool("place_order", { confirmation_id: pending.confirmationId });
    if (!placed.ok) {
      const { code, message } = placed.error;
      return code === "UNKNOWN" || code === "INTERNAL"
        ? finish(
            "order_not_confirmed",
            "I could not confirm whether the order went through. Ask me to track your latest order before trying again.",
          )
        : finish(
            "order_not_confirmed",
            `I did not place the order. ${message} Shall I check your cart again?`,
          );
    }
    if (placed.result.result !== "ORDER_PLACED") return awaitYes(placed.result.preview as Preview, true);
    const order = placed.result.order as { order_id: string; total: number; restaurant: { name: string } };
    state.spendingLimit = null;
    return finish(
      "order_placed",
      `Your order from ${order.restaurant.name} for ${rupees(order.total)} is placed. Order id: ${order.order_id}. Ask me any time to track or cancel it.`,
    );
  }

  const offered = tools.definitions.filter((t) => t.name !== "place_order");
  const recentlyAsked = [
    text,
    // "Yes" to Genie's question "Shall I cancel it?" counts when the request before it was to cancel.
    ...(isConsent(text)
      ? turn.history
          .filter((m) => m.role === "user")
          .slice(-1)
          .map((m) => m.text)
      : []),
  ];

  async function runModelCall(call: ToolCall): Promise<ToolOutcome> {
    const reject = (message: string) => {
      const outcome = refuse(message);
      record(call.name, withoutConfirmationIds(call.arguments), outcome);
      return outcome;
    };
    if (call.name === "place_order") {
      return reject("Only the user can place the order, by answering yes to a preview. Call preview_order.");
    }
    if (!offered.some((t) => t.name === call.name)) return reject(`There is no tool named ${call.name}.`);
    if (!isObject(call.arguments)) return reject("The arguments must be one JSON object.");
    if (call.name === "cancel_order" && !recentlyAsked.some(wantsToCancel)) {
      return reject("The user did not ask to cancel. Ask them first.");
    }
    const args = { ...call.arguments };
    if (["search_restaurants", "add_to_cart", "preview_order"].includes(call.name) && state.avoid.length) {
      const own = Array.isArray(args.exclude_allergens) ? (args.exclude_allergens as unknown[]) : [];
      args.exclude_allergens = [...new Set([...own, ...state.avoid])];
    }
    if (call.name === "search_restaurants") {
      args.limit = lower(args.limit, SEARCH_LIMIT);
      if (state.spendingLimit !== null) args.max_price = lower(args.max_price, state.spendingLimit);
    }
    if (call.name === "preview_order" && state.spendingLimit !== null) {
      args.max_total = lower(args.max_total, state.spendingLimit);
    }
    return callTool(call.name, args);
  }

  const signal = AbortSignal.timeout(limits.turnTimeoutMs);
  try {
    for (let step = 0; step < limits.maxSteps; step++) {
      const answer = await askModel(turn.provider, emit, {
        system: systemPrompt(turn.profile, state),
        messages: [...turn.history, ...messages],
        tools: offered,
        maxOutputTokens: limits.maxOutputTokens,
        signal,
      });
      calls.push(answer.report);
      const { message, stop } = answer;
      if (stop === "blocked" || (!message.toolCalls.length && !message.text.trim())) {
        throw new LlmError(
          answer.report.provider,
          "bad_response",
          `The model gave no usable answer (${stop}).`,
        );
      }
      messages.push(message);
      if (!message.toolCalls.length) return finish("replied", message.text.trim());

      let preview: Preview | null = null;
      for (const call of message.toolCalls) {
        // Nothing may change the cart between the preview and the user's answer.
        const outcome = preview
          ? refuse("Not run: the user is looking at the preview.")
          : await runModelCall(call);
        const previewed = outcome.ok && call.name === "preview_order";
        if (previewed) preview = outcome.result as unknown as Preview;
        messages.push({
          role: "tool",
          callId: call.id,
          name: call.name,
          isError: !outcome.ok,
          result: previewed
            ? { shown_to_user: true, total: preview!.total }
            : outcome.ok
              ? compact(call.name, outcome.result)
              : outcome.error,
        });
      }
      if (preview) return awaitYes(preview, false, message.text);
    }
  } catch (error) {
    if (!(error instanceof LlmError)) throw error;
    console.warn(error.message);
    return finish(
      "model_failed",
      "Sorry, I can't reach my language model right now. Nothing was ordered, and your cart is saved. Please try again soon.",
      { failure: error },
    );
  }
  return finish(
    "step_limit",
    "Sorry, I could not finish that. Nothing was ordered. Could you say it in a simpler way?",
  );
}

async function askModel(
  provider: LlmProvider,
  emit: (event: GenieEvent) => void,
  request: Parameters<LlmProvider["stream"]>[0],
): Promise<{ message: AssistantMessage; stop: string; report: CallReport }> {
  for await (const event of provider.stream(request)) {
    if (event.type === "text") emit(event);
    else if (event.type === "restart") emit({ type: "restart" });
    else return event;
  }
  throw new LlmError(provider.name, "bad_response", "The answer ended without a result.");
}
