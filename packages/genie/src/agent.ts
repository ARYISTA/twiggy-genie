import {
  type Cart,
  type GenieEvent,
  type MenuResult,
  otherRestaurantSchema,
  type Preview,
  type SearchResult,
  type TraceEntry,
} from "@twiggy/contracts";
import type { schema } from "@twiggy/commerce";
import { compact, withoutConfirmationIds } from "./compact.ts";
import {
  agreesToReplace,
  foodsToAvoid,
  isConsent,
  isPick,
  isVague,
  lineToSwap,
  minutesLimit,
  namedRestaurant,
  namesCity,
  spendingLimit,
  statesQuantity,
  wantsJain,
  wantsSpicy,
  wantsToCancel,
  wantsToOrder,
  wantsToRemove,
  wantsToSwap,
} from "./language.ts";
import { Lookups, plainName, SPICY } from "./lookups.ts";
import {
  type AssistantMessage,
  type CallReport,
  LlmError,
  type LlmProvider,
  type Message,
  type ToolCall,
} from "./llm/types.ts";
import { type AgentProfile, systemPrompt } from "./prompt.ts";
import type { ToolDefinition } from "./llm/types.ts";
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
  /** The time by the server's clock. */
  now?: Date;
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
const REPLACEMENT_MINUTES = 10;
const LOOKUP_TOOLS = ["search_restaurants", "get_menu"];
/** Arguments of `add_to_cart` that only code may set. The model is not told about them. */
const CODE_ONLY = ["replace_cart", "expected_cart", "max_total"];
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const refuse = (message: string): ToolOutcome => ({
  ok: false,
  error: { code: "NOT_ALLOWED", message },
  ms: 0,
});
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const without = (value: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
const forModel = (t: ToolDefinition): ToolDefinition =>
  t.name === "add_to_cart" && isObject(t.inputSchema.properties)
    ? { ...t, inputSchema: { ...t.inputSchema, properties: without(t.inputSchema.properties, CODE_ONLY) } }
    : t;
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
  const now = turn.now ?? new Date();
  const asked = turn.state.replacement;
  const replacement = asked && new Date(asked.expiresAt) > now ? asked : null;
  const state: schema.ConversationState = {
    // Whatever happens next, this preview cannot be confirmed by a later message.
    pending: null,
    replacement: null,
    spendingLimit: spendingLimit(text) ?? turn.state.spendingLimit,
    avoid: [...new Set([...turn.state.avoid, ...foodsToAvoid(text)])],
    offered: [],
  };
  const lookups = new Lookups(text);
  const offeredBefore = turn.state.offered;
  const messages: Message[] = [{ role: "user", text }];
  const trace: TraceEntry[] = [];
  const calls: CallReport[] = [];
  const finish = (
    outcome: Outcome,
    reply: string,
    { remember = reply, failure = null }: { remember?: string; failure?: LlmError | null } = {},
  ): TurnResult => {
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

  if (replacement && agreesToReplace(text)) {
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

  // Requests that no search can answer get their question straight away. An answer to Genie's own question does not.
  const lastReply = turn.history.findLast((m) => m.role === "assistant")?.text ?? "";
  if (isVague(text) && !lastReply.includes("?")) {
    return finish(
      "replied",
      "What are you in the mood for? You can name a dish, a cuisine, a spice level or a price limit.",
    );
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

  const offered = tools.definitions.filter((t) => t.name !== "place_order").map(forModel);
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
    if (call.name === "cancel_order" && !recentlyAsked.some(wantsToCancel)) {
      return reject("The user did not ask to cancel. Ask them first.");
    }
    const args = limited(call.name, call.arguments);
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

  /** The arguments of the last `add_to_cart`, which a yes to a cart replacement repeats. */
  let sentToCart: Record<string, unknown> = {};
  /** The cart was changed by a swap and the user has not seen it yet. */
  let swapped = false;

  function wrongDish(dishId: unknown): string | null {
    const dish = lookups.dishes.get(String(dishId));
    if (onlyFrom && itsDishes.size && !itsDishes.has(String(dishId))) {
      return `The user asked for ${onlyFrom.name}, and ${dish?.name ?? "this dish"} is from another restaurant.`;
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
      expiresAt: new Date(now.getTime() + REPLACEMENT_MINUTES * 60_000).toISOString(),
    };
    return finish(
      "awaiting_cart_replacement",
      `Your cart has ${cart.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")} from **${cart.restaurant.name}**, and a cart can hold one restaurant. Shall I empty it and add ${cart.quantity} × ${cart.dish_name} from **${cart.new_restaurant.name}**? Reply **yes** to replace your cart. This does not place an order.`,
    );
  };

  const withChatAllergies = () => ({
    diet: turn.profile.diet,
    allergens: [...new Set([...turn.profile.allergens, ...state.avoid])],
  });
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
  try {
    for (let step = 0; step < limits.maxSteps; step++) {
      const answer = await askModel(turn.provider, emit, {
        system: systemPrompt(turn.profile, state, [
          ...notes,
          ...(lookups.closed
            ? [
                "No more lookups in this message. Act on what you found, or tell the user why it is not possible.",
              ]
            : []),
        ]),
        messages: [...turn.history, ...messages],
        tools: lookups.closed ? offered.filter((t) => !LOOKUP_TOOLS.includes(t.name)) : offered,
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
      // It still wants to search after being stopped, so code answers instead.
      if (lookups.closed && message.toolCalls.some((c) => LOOKUP_TOOLS.includes(c.name))) {
        return swapped ? await showCart("") : finish("replied", lookups.explain(withChatAllergies()));
      }
      messages.push(message);
      if (!message.toolCalls.length) {
        if (swapped) return await showCart(message.text.trim());
        if (leaving && recentlyAsked.some(wantsToSwap)) {
          return finish("replied", `${message.text.trim()}\n\nYour cart has not changed.`);
        }
        const removed = leaving && (await callTool("add_to_cart", leaving));
        const empty = removed?.ok && !(removed.result as unknown as Cart).items.length;
        const note = lookups.farNote(message.text);
        const reply = [message.text.trim(), ...(note ? [note] : [])].join("\n\n");
        return finish("replied", empty ? `${reply}\n\nYour cart is now empty.` : reply);
      }

      let preview: Preview | null = null;
      let replace: { args: Record<string, unknown>; details: unknown } | null = null;
      for (const call of message.toolCalls) {
        // Nothing may change the cart between a preview or question and the user's answer.
        const outcome: ToolOutcome =
          preview || replace
            ? refuse(`Not run: the user is looking at the ${preview ? "preview" : "question"}.`)
            : await runModelCall(call);
        if (!outcome.ok && outcome.error.code === "CART_HAS_OTHER_RESTAURANT") {
          replace = { args: without(sentToCart, CODE_ONLY), details: outcome.error.details };
        }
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
      // The model's own words are left out: only code may describe what the user agrees to.
      if (replace) return askToReplace(replace.args, replace.details);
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
  return swapped ? showCart("") : finish("step_limit", lookups.explain(withChatAllergies()));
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
