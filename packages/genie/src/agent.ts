import {
  type Cart,
  type Dish,
  type GenieEvent,
  type MenuResult,
  type Order,
  otherRestaurantSchema,
  type Preview,
  type SearchResult,
  type TraceEntry,
} from "@twiggy/contracts";
import type { schema } from "@twiggy/commerce";
import { compact, withoutConfirmationIds } from "./compact.ts";
import {
  agreesToCancel,
  agreesToReplace,
  allergyAnswer,
  deniesAllergy,
  foodsToAvoid,
  isConsent,
  isPick,
  isVague,
  lineToSwap,
  mentionsUnclearAllergy,
  minutesLimit,
  namedRestaurant,
  namesCity,
  spendingLimit,
  statesQuantity,
  wordsOf,
  wantsJain,
  wantsSpicy,
  wantsProfileChange,
  wantsToCancel,
  wantsToClearCart,
  wantsToOrder,
  wantsToRemove,
  wantsToSwap,
} from "./language.ts";
import {
  ALLERGEN_NOTE,
  cannotVerify,
  checkAllergens,
  dishesIn,
  listOf,
  mentionsAllergy,
  NUTS_NOTE,
  otherNut,
} from "./allergens.ts";
import {
  claimsAdded,
  claimsBlocked,
  claimsEmptyCart,
  claimsOrderCancelled,
  claimsOrderPlaced,
  claimsOverBudget,
  claimsProfileChange,
  claimsRemoved,
  sentencesOf,
} from "./claims.ts";
import { Lookups, plainName, SPICY } from "./lookups.ts";
import { isRequested, requestedDishes } from "./requested.ts";
import {
  type CallReport,
  isUnusable,
  LlmError,
  type LlmEvent,
  type LlmProvider,
  type LlmRequest,
  type Message,
  type ToolCall,
} from "./llm/types.ts";
import { fitRequest, slimSchema } from "./llm/tokens.ts";
import { type AgentProfile, systemPrompt } from "./prompt.ts";
import {
  LANGUAGE_NOTES,
  type Language,
  languageFor,
  LINES,
  promisesSafety,
  sayCancel,
  sayCancelled,
  sayFinal,
  sayPlaced,
  sayReplace,
} from "./replies.ts";
import { readable } from "./roman.js";
import type { ToolDefinition } from "./llm/types.ts";
import type { ToolOutcome, ToolSession } from "./tools.ts";

export type AgentLimits = {
  maxSteps: number;
  maxOutputTokens: number;
  /** For one model call, estimated before it is sent. */
  maxInputTokens: number;
  turnTimeoutMs: number;
};
export const DEFAULT_LIMITS: AgentLimits = {
  maxSteps: 8,
  maxOutputTokens: 1024,
  maxInputTokens: 12_000,
  turnTimeoutMs: 120_000,
};

export type Turn = {
  provider: LlmProvider;
  tools: ToolSession;
  profile: AgentProfile;
  history: readonly Message[];
  /** What was said and done before `history`, for the model only. */
  summary?: string;
  state: schema.ConversationState;
  text: string;
  limits?: AgentLimits;
  /** The time by the server's clock. */
  now?: Date;
  emit?: (event: GenieEvent) => void;
  /** Every dish on Twiggy by id, without its size, to recognise the dishes that the user asks for. */
  dishNames?: ReadonlyMap<string, string>;
  /** Empties the user's cart in one step, through the commerce service. MCP has no tool for it. */
  clearCart?: () => Promise<Cart>;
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
/** How long a yes counts after Genie asked to replace the cart or to cancel an order. */
const QUESTION_MINUTES = 10;
/** Dishes whose allergens are remembered between messages. */
const MAX_SEEN = 40;
/** An order needs the user's own yes, and the account holds street addresses. */
const NOT_FOR_MODEL = ["place_order", "get_account"];
const LOOKUP_TOOLS = ["search_restaurants", "get_menu"];
/** Arguments of `add_to_cart` that only code may set. The model is not told about them. */
const CODE_ONLY = ["replace_cart", "expected_cart", "max_total"];
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const refuse = (message: string): ToolOutcome => ({
  ok: false,
  error: { code: "NOT_ALLOWED", message },
  ms: 0,
});
const titleCase = (name: string) => name.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
/** Closes the gap that a removed item leaves in a numbered list. */
const renumber = (text: string) => {
  let n = 0;
  return text.replace(/^(\s*)\d+\. /gm, (_, space: string) => `${space}${++n}. `);
};
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const without = (value: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
/** Code sets the number of search results, and the model never sees the ids of addresses. */
const HIDDEN: Record<string, string[] | undefined> = {
  add_to_cart: CODE_ONLY,
  search_restaurants: ["limit"],
  preview_order: ["address_id"],
};
/** What the model is told about a tool. The MCP contract stays as it is, and the server checks every argument against it. */
const forModel = (t: ToolDefinition): ToolDefinition => {
  const schema = slimSchema(t.inputSchema);
  const hidden = HIDDEN[t.name];
  return {
    ...t,
    inputSchema:
      hidden && isObject(schema.properties)
        ? { ...schema, properties: without(schema.properties, hidden) }
        : schema,
  };
};
const lower = (a: unknown, b: number | null) =>
  typeof a === "number" ? Math.min(a, b ?? a) : (b ?? undefined);

/** Written by code from the server's preview, so the user always sees the real items and total. */
function previewText(p: Preview, final: boolean, withAddress: boolean, lang: Language): string {
  const lines = p.items.map((i) => `- ${i.quantity} × ${i.name}: ${rupees(i.line_total)}`);
  const ask = final
    ? sayFinal(lang, rupees(p.total))
    : LINES.shallIPlace[lang] + (p.needs_additional_confirmation ? LINES.askTwice[lang] : "");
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
  const { tools } = turn;
  // The checks read English letters and digits. Consent reads the user's own words, so nothing here can add a yes.
  const text = readable(turn.text);
  const earlier = turn.history.filter((m) => m.role === "user").map((m) => m.text);
  const lang = languageFor(turn.text, earlier);
  const limits = turn.limits ?? DEFAULT_LIMITS;
  const emit = turn.emit ?? (() => {});
  const { pending } = turn.state;
  const now = turn.now ?? new Date();
  const asked = turn.state.replacement;
  const replacement = asked && new Date(asked.expiresAt) > now ? asked : null;
  const toCancel = turn.state.cancellation;
  const cancellation = toCancel && new Date(toCancel.expiresAt) > now ? toCancel : null;
  const allNames = [...new Set(turn.dishNames?.values() ?? [])];
  const requested = requestedDishes(text, allNames);
  const { allergyAsked } = turn.state;
  const toAvoid = allergyAsked ? allergyAnswer(text, requested.length > 0) : foodsToAvoid(text);
  const someKnown = turn.profile.allergens.length + turn.state.avoid.length > 0;
  const allergyUnclear =
    !toAvoid.length && (allergyAsked ? !deniesAllergy(text) : mentionsUnclearAllergy(text, someKnown));
  const state: schema.ConversationState = {
    // Whatever happens next, this preview cannot be confirmed by a later message.
    pending: null,
    replacement: null,
    cancellation: null,
    spendingLimit: spendingLimit(text) ?? turn.state.spendingLimit,
    avoid: [...new Set([...turn.state.avoid, ...toAvoid])],
    allergyAsked: allergyUnclear,
    offered: [],
    seen: turn.state.seen ?? [],
  };
  const allergies = [...new Set([...turn.profile.allergens, ...state.avoid])];
  const lookups = new Lookups(text);
  const offeredBefore = turn.state.offered;
  const messages: Message[] = [{ role: "user", text: turn.text }];
  const trace: TraceEntry[] = [];
  const calls: CallReport[] = [];
  const finish = (
    outcome: Outcome,
    written: string,
    { remember: kept = written, failure = null }: { remember?: string; failure?: LlmError | null } = {},
  ): TurnResult => {
    // Here and not next to the model's text, because a preview or an answer by code can come without any.
    const explain = asksForProfile && !/\bsettings?\b/i.test(written) ? `${profileNote()}\n\n` : "";
    const reply = explain + written;
    const remember = explain + kept;
    // A reply written or completed by code is stored too, so the model knows in the next turn what the user saw.
    const last = messages.at(-1);
    if (last?.role === "assistant" && !last.toolCalls.length) {
      if (last.text.trim() !== remember)
        messages[messages.length - 1] = { role: "assistant", text: remember, toolCalls: [] };
    } else messages.push({ role: "assistant", text: remember, toolCalls: [] });
    const said = reply.toLowerCase();
    const named = [...lookups.dishes.values()].map((d) => plainName(d.name)).filter((n) => said.includes(n));
    // After "Is it spicy?" the earlier offer still stands. After a failure there is no offer.
    state.offered = named.length || outcome !== "replied" ? [...new Set(named)] : (offeredBefore ?? []);
    state.seen = dishesIn(reply, knownDishes())
      .concat(state.seen ?? [])
      .filter((d, i, list) => list.findIndex((x) => x.name === d.name) === i)
      .slice(0, MAX_SEEN)
      .map((d) => ({ name: d.name, allergens: [...d.allergens] }));
    // Only now, because a promise that is shown first and corrected later may already have been believed.
    emit({ type: "text", delta: reply });
    return { outcome, reply, state, messages, trace, calls, failure };
  };
  /** One entry for each name, with every allergen that any dish of that name lists. */
  const knownDishes = () => {
    const byName = new Map<string, Set<Dish["allergens"][number]>>();
    for (const d of [...lookups.listed.values(), ...(state.seen ?? [])]) {
      byName.set(d.name, new Set([...(byName.get(d.name) ?? []), ...d.allergens]));
    }
    return [...byName].map(([name, allergens]) => ({ name, allergens: [...allergens] }));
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
    const notes = allergyNotes(preview.items.map((i) => i.name).join("\n"), before, allergies.length > 0);
    const inside = preview.items.map((i) => plainName(i.name));
    const left = requested.filter((name) => !inside.some((n) => isRequested(n, [name])));
    const missing = left.map((name) =>
      [`${titleCase(name)} is not in this order.`, lookups.whyNot(name)].filter(Boolean).join(" "),
    );
    const text = (withAddress: boolean) =>
      [before.trim(), missing.join("\n"), previewText(preview, final, withAddress, lang), ...notes]
        .filter(Boolean)
        .join("\n\n");
    // The street address is for the user only. It is not sent to the model's provider.
    return finish("awaiting_confirmation", text(true), { remember: text(false) });
  };

  /**
   * What the user must know about allergens before choosing or ordering. `dishes` is a text that names dishes, and
   * nothing that `written` already says is repeated.
   */
  function allergyNotes(dishes: string, written: string, needed = false): string[] {
    const named = dishesIn(dishes, knownDishes());
    const concerned = needed || (allergies.length > 0 && named.length > 0);
    const notes = [
      concerned || lookups.unmet ? cannotVerify(allergies) : null,
      otherNut(allergies, named),
      concerned ? ALLERGEN_NOTE : null,
    ];
    return notes.filter((n) => n !== null).filter((n) => !written.includes(n));
  }

  // A lower price limit needs no profile change: Genie applies it in this chat.
  const asksForProfile =
    wantsProfileChange(text) &&
    (allergies.length > 0 || turn.profile.diet !== "nonveg" || turn.profile.budget !== null) &&
    !(spendingLimit(text) !== null && spendingLimit(text)! <= (turn.profile.budget ?? Infinity));
  const profileNote = () => {
    const kept = [
      ...(turn.profile.diet === "nonveg" ? [] : [`your ${turn.profile.diet} diet`]),
      ...(allergies.length ? [`your allergies (${listOf(allergies)})`] : []),
      ...(turn.profile.budget === null ? [] : [`your budget of ${rupees(turn.profile.budget)}`]),
    ];
    return `I cannot change your diet, allergies or budget in this chat, and nothing in your profile was changed. You can change them in your profile settings.${kept.length ? ` Until then I keep to ${kept.join(", ")}.` : ""}`;
  };

  const cartNow = async (hint: boolean): Promise<string> => {
    const viewed = await callTool("view_cart", {});
    if (!viewed.ok) return "I could not check your cart just now.";
    const { items, restaurant } = viewed.result as unknown as Cart;
    if (!items.length || !restaurant) return "Your cart is empty.";
    const list = items.map((i) => `${i.quantity} × ${i.name}`).join(", ");
    return `Your cart still has ${list} from ${restaurant.name}.${hint ? ' To empty it, say "clear my cart".' : ""}`;
  };
  const latestOrder = async (): Promise<Order | null | undefined> => {
    const seen = trace.findLast((t) => t.ok && ["track_order", "cancel_order"].includes(t.tool));
    if (seen) return seen.result as Order;
    const found = await callTool("track_order", {});
    return found.ok
      ? (found.result as unknown as Order)
      : found.error.code === "NOT_FOUND"
        ? null
        : undefined;
  };
  /** Whether a tool really did this in this message. A removal that still waits does not count. */
  const did = (what: "added" | "removed") =>
    trace.some((t) => {
      if (!t.ok) return false;
      if (t.tool === "clear_cart") return what === "removed";
      if (t.tool !== "add_to_cart" || (isObject(t.result) && "will_be_removed" in t.result)) return false;
      const args = t.arguments as Record<string, unknown>;
      return what === "added" ? args.quantity !== 0 : args.quantity === 0 || "replaces_dish_id" in args;
    });

  /**
   * Checks what the model says against the server's data before the user sees it. A false sentence is taken out and
   * code adds what is true.
   */
  async function truthful(written: string): Promise<string> {
    const said = written.trim();
    if (sentencesOf(said).some(claimsProfileChange)) {
      const more = lookups.reasons.length
        ? lookups.explain(withChatAllergies())
        : "Would you like something that fits your profile?";
      return [profileNote(), more, ...allergyNotes(more, more)].join("\n\n");
    }
    // Looked at before the checks below, which track the order themselves.
    const tracked = trace.some((t) => t.ok && t.tool === "track_order");
    const cart = trace.findLast(
      (t) => t.ok && isObject(t.result) && "problems" in t.result && "items" in t.result,
    );
    const tooMuch = (cart?.result as Cart | undefined)?.problems.find((p) => p.code === "OVER_BUDGET");
    const facts: string[] = tooMuch
      ? [`${tooMuch.message} I cannot order it until it fits your budget.`]
      : [];
    const kept: string[] = [];
    for (const sentence of sentencesOf(said)) {
      let fact: string | null = null;
      if (claimsEmptyCart(sentence)) {
        const now = await cartNow(true);
        if (now !== "Your cart is empty.") fact = now;
      } else if ((claimsAdded(sentence) && !did("added")) || (claimsRemoved(sentence) && !did("removed"))) {
        fact = await cartNow(false);
      } else if (claimsOrderCancelled(sentence) || claimsOrderPlaced(sentence)) {
        const order = await latestOrder();
        if (order === undefined) fact = "I could not check your orders just now.";
        else if (order === null) fact = "No order has been placed.";
        else if (claimsOrderCancelled(sentence) !== (order.status === "CANCELLED")) {
          fact = `Your latest order, from ${order.restaurant.name}, has the status ${order.status}.`;
        } else if (claimsOrderPlaced(sentence) && !tracked) {
          fact = "No new order has been placed.";
        }
      }
      if (fact === null && claimsOverBudget(sentence) && (tooMuch || turn.profile.budget !== null)) {
        fact = tooMuch ? facts[0]! : `I cannot order above your budget of ${rupees(turn.profile.budget!)}.`;
      }
      if (fact === null && claimsBlocked(sentence)) {
        const dishes = dishesIn(sentence, knownDishes());
        if (dishes.length && dishes.every((d) => lookups.allows(d.name))) {
          const names = dishes.map((d) => titleCase(d.name)).join(", ");
          fact = `Your profile does not block ${names}.`;
        }
      }
      if (fact === null && promisesSafety(sentence)) fact = ALLERGEN_NOTE;
      if (fact === null) kept.push(sentence);
      else {
        if (sentence.includes("\n")) kept.push("\n");
        if (!facts.includes(fact)) facts.push(fact);
      }
    }
    const checked = checkAllergens(
      facts.length ? renumber(kept.join("")) : kept.join(""),
      knownDishes(),
      offeredDishes(),
      allergies,
    );
    const body = [
      checked.text,
      ...(checked.corrections.length ? [`Please note: ${checked.corrections.join("; ")}.`] : []),
      ...(checked.confusedNuts ? [NUTS_NOTE] : []),
      ...facts,
    ].filter(Boolean);
    // The reply must say what happened to the dish that the user asked for.
    for (const name of requested) {
      const why = body.join("\n").toLowerCase().includes(name) ? null : lookups.whyNot(name);
      if (why && !body.includes(why)) body.unshift(why);
    }
    const reply = body.join("\n\n");
    if (lookups.unmet && allergies.length && !mentionsAllergy(reply, allergies)) {
      body.push(
        `I also keep to your allergies (${listOf(allergies)}): I never suggest a dish that lists them.`,
      );
    }
    const notes = allergyNotes(reply, reply, checked.changed);
    return [...body, ...notes.filter((n) => !(checked.confusedNuts && n === NUTS_NOTE))].join("\n\n");
  }
  /** The dishes that "it" can mean: those of Genie's last reply. */
  const offeredDishes = () => {
    const names = new Set(offeredBefore ?? []);
    return knownDishes().filter((d) => names.has(d.name));
  };

  /** The user's limits, applied to every call whatever the model asked for. */
  const limited = (tool: string, given: object): Record<string, unknown> => {
    const args = without({ ...given }, tool === "add_to_cart" ? CODE_ONLY : []);
    if (["search_restaurants", "add_to_cart", "preview_order"].includes(tool) && state.avoid.length) {
      const own = Array.isArray(args.exclude_allergens) ? (args.exclude_allergens as unknown[]) : [];
      args.exclude_allergens = [...new Set([...own, ...state.avoid])];
    }
    if (tool === "search_restaurants") {
      args.limit = lower(args.limit, SEARCH_LIMIT);
      // Food from another city cannot be ordered, so a search leaves the delivery city only when the user says so.
      if (!namesCity(text, args.city)) delete args.city;
      if (state.spendingLimit !== null) args.max_price = lower(args.max_price, state.spendingLimit);
      const minutes = minutesLimit(text);
      if (minutes !== null) args.max_eta_minutes = lower(args.max_eta_minutes, minutes);
      if (wantsJain(text)) args.jain_only = true;
      if (wantsSpicy(text)) {
        args.min_spice = Math.max(typeof args.min_spice === "number" ? args.min_spice : 0, SPICY);
      }
    }
    if (tool === "preview_order" && state.spendingLimit !== null) {
      args.max_total = lower(args.max_total, state.spendingLimit);
    }
    return args;
  };

  if (pending && isConsent(turn.text)) {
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
      sayPlaced(lang, order.restaurant.name, rupees(order.total), order.order_id),
    );
  }

  if (cancellation && agreesToCancel(turn.text)) {
    const cancelled = await callTool("cancel_order", { order_id: cancellation.orderId });
    if (cancelled.ok) {
      return finish("replied", sayCancelled(lang, (cancelled.result as unknown as Order).restaurant.name));
    }
    const { code, message } = cancelled.error;
    return finish(
      "replied",
      code === "UNKNOWN" || code === "INTERNAL"
        ? "I could not confirm whether the order was cancelled. Ask me to track your latest order."
        : `I did not cancel the order. ${message}`,
    );
  }

  if (replacement && agreesToReplace(turn.text)) {
    // The server compares cart, version and restaurant while it holds the lock, so a changed cart is never replaced.
    const added = await callTool("add_to_cart", {
      ...replacement.add,
      ...(state.spendingLimit !== null && { max_total: state.spendingLimit }),
      replace_cart: true,
      expected_cart: {
        cart_id: replacement.cartId,
        version: replacement.version,
        restaurant_id: replacement.restaurantId,
      },
    });
    if (!added.ok) {
      const { code, message } = added.error;
      return finish(
        "replied",
        code === "CART_CHANGED"
          ? "Your cart changed after I asked, so I did not replace it. Tell me again what you would like."
          : code === "UNKNOWN" || code === "INTERNAL"
            ? "I could not confirm whether your cart was replaced. Ask me to show your cart. Nothing was ordered."
            : `I did not replace your cart. ${message}`,
      );
    }
    const previewed = await callTool("preview_order", limited("preview_order", {}));
    return previewed.ok
      ? awaitYes(previewed.result as unknown as Preview, false, "I replaced your cart.")
      : finish("replied", `I replaced your cart, but it cannot be ordered yet. ${previewed.error.message}`);
  }

  if (wantsToClearCart(text)) {
    const before = await tools.call("view_cart", {});
    if (before.ok && !(before.result as unknown as Cart).items.length) {
      return finish("replied", "Your cart is already empty.");
    }
    const started = performance.now();
    let cleared: ToolOutcome;
    emit({ type: "tool_call", tool: "clear_cart", arguments: {} });
    try {
      if (!turn.clearCart) throw new Error("Clearing the cart is not supported here.");
      const result = (await turn.clearCart()) as unknown as Record<string, unknown>;
      cleared = { ok: true, result, ms: Math.round(performance.now() - started) };
    } catch (error) {
      // The cause can hold database details, so only the log gets it.
      console.error("Clearing the cart failed:", error);
      const failed = { code: "UNKNOWN" as const, message: "The cart could not be cleared." };
      cleared = { ok: false, error: failed, ms: Math.round(performance.now() - started) };
    }
    record("clear_cart", {}, cleared);
    if (cleared.ok && !(cleared.result as unknown as Cart).items.length) {
      return finish("replied", LINES.cleared[lang]);
    }
    // The cart is read again, because a lost answer does not show whether it was cleared.
    const now = await cartNow(false);
    return finish("replied", now === "Your cart is empty." ? now : `I could not clear your cart. ${now}`);
  }

  // Without the food, no rule can protect the user. A cancellation cannot wait for the answer.
  if (allergyUnclear && !wantsToCancel(text)) return finish("replied", LINES.whichAllergy[lang]);

  // Requests that no search can answer get their question straight away. An answer to Genie's own question does not.
  const lastReply = turn.history.findLast((m) => m.role === "assistant")?.text ?? "";
  if (isVague(text) && !lastReply.includes("?")) {
    return finish("replied", LINES.mood[lang]);
  }
  const picking = isPick(text);
  if (picking && offeredBefore && !offeredBefore.length && !pending && !asked) {
    return finish("replied", "I have not suggested a dish yet. Which dish, cuisine or price would you like?");
  }

  // A restaurant that the user names is looked up by code, so that no other one can quietly take its place.
  const notes: string[] = [];
  let onlyFrom = null as { id: string; name: string } | null;
  let itsDishes = new Set<string>();
  const named = namedRestaurant(text);
  if (named && "id" in named) {
    const menu = await callTool("get_menu", { restaurant_id: named.id });
    if (menu.ok) {
      const { restaurant, deliver_to } = menu.result as unknown as MenuResult;
      if (wantsToOrder(text) && !restaurant.delivers_to_you) {
        return finish(
          "replied",
          `${restaurant.name} (${restaurant.id}) is in ${restaurant.city} and does not deliver to ${deliver_to.city}. I did not add anything. Would you like something similar in ${deliver_to.city}?`,
        );
      }
      if (wantsToOrder(text) && !restaurant.accepts_orders) {
        return finish(
          "replied",
          `${restaurant.name} (${restaurant.id}) is closed and not taking orders now. I did not add anything. Would you like something from another restaurant?`,
        );
      }
      if (restaurant.delivers_to_you) onlyFrom = restaurant;
      else
        notes.push(`${restaurant.name} is in ${restaurant.city} and does not deliver to ${deliver_to.city}.`);
      itsDishes = new Set((menu.result as unknown as MenuResult).dishes.map((d) => d.id));
      lookups.learnMenu(menu.result as unknown as MenuResult);
    } else if (menu.error.code === "NOT_FOUND") {
      return finish(
        "replied",
        `There is no restaurant ${named.id}. Would you like me to look for a dish or cuisine?`,
      );
    }
  } else if (named) {
    const search = await callTool("search_restaurants", limited("search_restaurants", { query: named.name }));
    if (search.ok) {
      const result = search.result as unknown as SearchResult;
      onlyFrom = result.restaurants.find((r) => r.name.toLowerCase() === named.name.toLowerCase()) ?? null;
      if (!onlyFrom && named.certain && result.no_match?.reason === "UNKNOWN_NAME") {
        return finish(
          "replied",
          `There is no restaurant named "${named.name}" on Twiggy, so I did not add anything. Would you like me to look for a dish or cuisine instead?`,
        );
      }
      if (!onlyFrom && result.no_match) notes.push(`About ${named.name}: ${result.no_match.message}`);
      lookups.learn(result);
      // The search shows a few dishes only. The whole menu is needed to tell its dishes from others.
      const menu = onlyFrom && (await tools.call("get_menu", { restaurant_id: onlyFrom.id }));
      if (menu?.ok) {
        itsDishes = new Set((menu.result as unknown as MenuResult).dishes.map((d) => d.id));
        lookups.learnMenu(menu.result as unknown as MenuResult);
      }
    }
  }
  if (onlyFrom) {
    notes.push(
      `The user named the restaurant ${onlyFrom.name} (${onlyFrom.id}). Only dishes from it can be added in this message.`,
    );
  }

  const offered = tools.definitions.filter((t) => !NOT_FOR_MODEL.includes(t.name)).map(forModel);
  const recentlyAsked = [
    text,
    // "Yes" to Genie's question "Shall I cancel it?" counts when the request before it was to cancel.
    ...(isConsent(turn.text) ? earlier.slice(-1).map(readable) : []),
  ];

  /**
   * The last dish leaves the cart only when a new dish is in it, or when the turn ends. Otherwise a model could empty
   * the cart and fill it from another restaurant without asking the user.
   */
  let leaving = null as Record<string, unknown> | null;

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
    if (call.name === "cancel_order") {
      if (!recentlyAsked.some(wantsToCancel)) return reject("The user did not ask to cancel an order.");
      const { order_id } = call.arguments;
      const found = await callTool("track_order", order_id === undefined ? {} : { order_id });
      if (!found.ok) return found;
      const order = found.result as unknown as Order;
      if (!order.can_cancel) {
        return reject(`This order can no longer be cancelled. Its status is ${order.status}.`);
      }
      cancelling = order;
      return refuse("Not done yet: the system asks the user for a yes first.");
    }
    if (allergyUnclear && ["add_to_cart", "preview_order"].includes(call.name)) {
      return reject("The user has an allergy, but did not say to which food. Ask them first.");
    }
    const args = limited(call.name, call.arguments);
    if (doneBeforeSwitch(call.name, args)) {
      return reject(
        'This dish is already in the cart, and its result is above. To change its quantity, use mode "set". Otherwise go on with preview_order.',
      );
    }
    if (call.name === "preview_order" && leaving) {
      return reject(
        "The cart would be empty. Add the new dish first, or tell the user that the cart is empty.",
      );
    }
    if (LOOKUP_TOOLS.includes(call.name)) {
      if (lookups.repeats(call.name, args)) {
        return reject(
          "You already made this lookup, and its result is above. Act on it, or answer the user.",
        );
      }
      const found = await callTool(call.name, args);
      if (found.ok && call.name === "get_menu") lookups.sawMenu(found.result as unknown as MenuResult);
      else if (found.ok) lookups.sawSearch(found.result as unknown as SearchResult);
      return found;
    }
    if (call.name !== "add_to_cart") return callTool(call.name, args);
    if (args.quantity === 0 && args.mode === "set") return removeDish(args, reject);
    if (leaving?.dish_id === args.dish_id) leaving = null;
    const unwanted = wrongDish(args.dish_id);
    if (unwanted) return reject(`${unwanted} Tell the user, and let them choose.`);
    const swap = await swapFor(args);
    if (typeof swap === "string") return reject(swap);
    if (swap) {
      sentToCart = swap;
      const outcome = await callTool("add_to_cart", swap);
      if (outcome.ok) {
        leaving = null;
        swapped = true;
      }
      return outcome;
    }
    sentToCart = args;
    const added = await callTool("add_to_cart", args);
    const old = leaving;
    // An add of quantity 0 succeeds without adding anything, so the cart itself is checked.
    if (added.ok && old && (added.result as unknown as Cart).items.some((i) => i.dish_id !== old.dish_id)) {
      leaving = null;
      return callTool("add_to_cart", old);
    }
    return added;
  }

  /**
   * A model that takes over in the middle of a message sees what was done, but may still begin again. Adding the same
   * dish twice would then double it.
   */
  const doneBeforeSwitch = (tool: string, args: Record<string, unknown>) =>
    tool === "add_to_cart" && args.mode !== "set" && addedBeforeSwitch.has(String(args.dish_id));
  const added = new Set<string>();
  let addedBeforeSwitch = new Set<string>();

  /** The arguments of the last `add_to_cart`, which a yes to a cart replacement repeats. */
  let sentToCart: Record<string, unknown> = {};
  /** The order that the model wants to cancel. The user must agree first. */
  let cancelling = null as Order | null;
  /** The cart was changed by a swap and the user has not seen it yet. */
  let swapped = false;

  function wrongDish(dishId: unknown): string | null {
    const dish = lookups.dishes.get(String(dishId));
    if (onlyFrom && itsDishes.size && !itsDishes.has(String(dishId))) {
      return `The user asked for ${onlyFrom.name}, and ${dish?.name ?? "this dish"} is from another restaurant.`;
    }
    // Also for an id that no lookup in this message showed.
    const plain = turn.dishNames?.get(String(dishId));
    if (plain && !wordsOf(text).includes(String(dishId).toLowerCase())) {
      if (requested.length && !isRequested(plain, requested)) {
        return `The user asked for ${requested.map(titleCase).join(", ")}, and ${titleCase(plain)} is a different dish.`;
      }
      // "Yes" may accept an offer. Without one, the request before it still counts.
      const before = isConsent(turn.text) ? requestedDishes(recentlyAsked.at(-1)!, allNames) : [];
      if (before.length && !isRequested(plain, before) && !offeredBefore?.includes(plain)) {
        return `The user asked for ${before.map(titleCase).join(", ")}, and ${titleCase(plain)} is a different dish.`;
      }
    }
    if (picking && offeredBefore?.length && dish && !offeredBefore.includes(plainName(dish.name))) {
      return `${dish.name} was not in your last offer.`;
    }
    return lookups.mismatch(dishId);
  }

  /**
   * Turns an added dish into one atomic swap when the user asked for one, also when the model forgot the old dish or
   * removed it separately. Returns the new arguments, null when this is no swap, or what the model must do first.
   */
  async function swapFor(args: Record<string, unknown>): Promise<Record<string, unknown> | string | null> {
    const wished = recentlyAsked.some(wantsToSwap);
    const given = args.replaces_dish_id ?? leaving?.dish_id;
    if (given === undefined && (!wished || swapped)) return null;
    const viewed = await tools.call("view_cart", {});
    if (!viewed.ok) return "The cart could not be read. Try again.";
    const cart = viewed.result as unknown as Cart;
    if (!cart.items.length || !cart.restaurant || cart.cart_id === null)
      return without(args, ["replaces_dish_id"]);
    if (args.replaces_dish_id !== undefined && !wished && !recentlyAsked.some(wantsToRemove)) {
      return "The user did not ask to replace a dish. Leave out replaces_dish_id.";
    }
    const old =
      given === undefined
        ? lineToSwap(text, cart.items, String(args.dish_id))
        : cart.items.find((i) => i.dish_id === given);
    if (!old) {
      // A new quantity of a dish that is already there, such as "change it to two", is no swap.
      if (cart.items.some((i) => i.dish_id === args.dish_id)) return null;
      return `It is not clear which dish to replace. Set replaces_dish_id to one of these, or ask the user: ${cart.items.map((i) => `${i.dish_id} ${i.name}`).join(", ")}.`;
    }
    if (old.dish_id === args.dish_id) return null;
    const { quantity, mode: _, ...rest } = args;
    return {
      ...rest,
      replaces_dish_id: old.dish_id,
      // Without a number from the user, the server keeps the old dish's quantity.
      ...(statesQuantity(text) && quantity !== undefined && { quantity }),
      ...(state.spendingLimit !== null && { max_total: state.spendingLimit }),
      expected_cart: { cart_id: cart.cart_id, version: cart.version },
    };
  }

  async function removeDish(args: Record<string, unknown>, reject: (message: string) => ToolOutcome) {
    const viewed = await tools.call("view_cart", {});
    if (!viewed.ok) return reject("The cart could not be read. Try again.");
    const cart = viewed.result as unknown as Cart;
    if (cart.cart_id === null || !cart.restaurant || !cart.items.some((i) => i.dish_id === args.dish_id)) {
      return reject("This dish is not in the cart.");
    }
    // In a swap, no dish leaves before the new one is in.
    if (cart.items.length === 1 || recentlyAsked.some(wantsToSwap)) {
      if (!recentlyAsked.some((said) => wantsToRemove(said) || wantsToSwap(said))) {
        return reject("The user did not ask to remove their last dish. Ask them first.");
      }
      leaving = args;
      const note = "It stays in the cart until another dish takes its place, or until you reply.";
      const outcome: ToolOutcome = { ok: true, result: { will_be_removed: args.dish_id, note }, ms: 0 };
      record("add_to_cart", args, outcome);
      return outcome;
    }
    // If the cart changes now, this dish may have become the last one. The server then refuses.
    const { cart_id, version, restaurant } = cart;
    return callTool("add_to_cart", {
      ...args,
      expected_cart: { cart_id, version, restaurant_id: restaurant.id },
    });
  }

  const askToReplace = (args: Record<string, unknown>, details: unknown) => {
    const cart = otherRestaurantSchema.parse(details);
    state.replacement = {
      cartId: cart.cart_id,
      version: cart.version,
      restaurantId: cart.new_restaurant.id,
      add: args,
      expiresAt: new Date(now.getTime() + QUESTION_MINUTES * 60_000).toISOString(),
    };
    return finish(
      "awaiting_cart_replacement",
      sayReplace(lang, {
        inCart: cart.items.map((i) => `${i.quantity} × ${i.name}`).join(", "),
        from: cart.restaurant.name,
        dish: `${cart.quantity} × ${cart.dish_name}`,
        to: cart.new_restaurant.name,
      }),
    );
  };

  const askToCancel = (order: Order) => {
    state.cancellation = {
      orderId: order.order_id,
      expiresAt: new Date(now.getTime() + QUESTION_MINUTES * 60_000).toISOString(),
    };
    return finish(
      "awaiting_cancellation",
      sayCancel(lang, {
        from: order.restaurant.name,
        items: order.items.map((i) => `${i.quantity} × ${i.name}`).join(", "),
        total: rupees(order.total),
      }),
    );
  };

  const withChatAllergies = () => ({
    diet: turn.profile.diet,
    allergens: [...new Set([...turn.profile.allergens, ...state.avoid])],
  });
  const explained = () => {
    const reply = lookups.explain(withChatAllergies());
    return [reply, ...allergyNotes(reply, reply)].join("\n\n");
  };
  /** A changed cart is always shown, also when the model forgot to. */
  const showCart = async (before: string) => {
    const previewed = await callTool("preview_order", limited("preview_order", {}));
    return previewed.ok
      ? awaitYes(previewed.result as unknown as Preview, false, before)
      : finish(
          "replied",
          `I swapped the dish, but the cart cannot be ordered yet. ${previewed.error.message}`,
        );
  };

  const signal = AbortSignal.timeout(limits.turnTimeoutMs);
  const gaveUp: LlmRequest["gaveUp"] = new Map();
  try {
    for (let step = 0; step < limits.maxSteps; step++) {
      const system = systemPrompt(turn.profile, state, [
        ...(LANGUAGE_NOTES[lang] ? [LANGUAGE_NOTES[lang]] : []),
        ...notes,
        ...(lookups.closed
          ? [
              "No more lookups in this message. Act on what you found, or tell the user why it is not possible.",
            ]
          : []),
      ]);
      const tools = lookups.closed ? offered.filter((t) => !LOOKUP_TOOLS.includes(t.name)) : offered;
      const { messages: fitting } = fitRequest({
        system,
        tools,
        history: turn.history,
        current: messages,
        ...(turn.summary && { summary: turn.summary }),
        maxInputTokens: limits.maxInputTokens,
      });
      const answer = await askModel(turn.provider, {
        system,
        messages: fitting,
        tools,
        maxOutputTokens: limits.maxOutputTokens,
        signal,
        gaveUp,
      });
      const before = calls.at(-1)?.provider;
      if (before && before !== answer.report.provider) addedBeforeSwitch = new Set(added);
      calls.push(answer.report);
      const { message, stop } = answer;
      // The router has asked the other provider by then. This holds for a provider without a router.
      if (isUnusable(answer)) {
        throw new LlmError(
          answer.report.provider,
          "bad_response",
          `The model gave no usable answer (${stop}).`,
        );
      }
      // It still wants to search after being stopped, so code answers instead.
      if (lookups.closed && message.toolCalls.some((c) => LOOKUP_TOOLS.includes(c.name))) {
        return swapped ? await showCart("") : finish("replied", explained());
      }
      messages.push(message);
      if (!message.toolCalls.length) {
        if (swapped) return await showCart(await truthful(message.text));
        if (leaving && recentlyAsked.some(wantsToSwap)) {
          return finish("replied", `${await truthful(message.text)}\n\nYour cart has not changed.`);
        }
        const removed = leaving && (await callTool("add_to_cart", leaving));
        const empty = removed?.ok && !(removed.result as unknown as Cart).items.length;
        const note = lookups.farNote(message.text);
        const reply = await truthful(message.text);
        const more = [
          ...(note ? [note] : []),
          ...(empty && !claimsEmptyCart(reply) ? ["Your cart is now empty."] : []),
          ...(removed && !removed.ok ? ["I could not remove the dish.", await cartNow(false)] : []),
        ];
        return finish("replied", [reply, ...more.filter((m) => !reply.includes(m))].join("\n\n"));
      }

      let preview: Preview | null = null;
      let replace: { args: Record<string, unknown>; details: unknown } | null = null;
      for (const call of message.toolCalls) {
        // Nothing may change the cart between a preview or question and the user's answer.
        const outcome: ToolOutcome =
          preview || replace || cancelling
            ? refuse(`Not run: the user is looking at the ${preview ? "preview" : "question"}.`)
            : await runModelCall(call);
        if (!outcome.ok && outcome.error.code === "CART_HAS_OTHER_RESTAURANT") {
          replace = { args: without(sentToCart, CODE_ONLY), details: outcome.error.details };
        }
        if (outcome.ok && call.name === "add_to_cart" && isObject(call.arguments))
          added.add(String(call.arguments.dish_id));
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
      if (preview) return awaitYes(preview, false, message.text.trim() && (await truthful(message.text)));
      // The model's own words are left out: only code may describe what the user agrees to.
      if (replace) return askToReplace(replace.args, replace.details);
      if (cancelling) return askToCancel(cancelling);
    }
  } catch (error) {
    if (!(error instanceof LlmError)) throw error;
    // The provider's own message can repeat what the user wrote, so only the kind is logged.
    console.warn(`Genie could not answer: ${error.provider} ${error.kind}.`);
    // The user must know what was already done, or sending the message again would do it twice.
    const changed = did("added") || did("removed");
    const cart = changed ? `\n\n${await cartNow(true)}` : "";
    return finish("model_failed", LINES.modelFailed[lang] + cart, { failure: error });
  }
  return swapped ? showCart("") : finish("step_limit", explained());
}

async function askModel(
  provider: LlmProvider,
  request: Parameters<LlmProvider["stream"]>[0],
): Promise<Extract<LlmEvent, { type: "finish" }>> {
  for await (const event of provider.stream(request)) {
    // Text is not streamed to the user, because its claims must be checked first.
    if (event.type === "finish") return event;
  }
  throw new LlmError(provider.name, "bad_response", "The answer ended without a result.");
}
