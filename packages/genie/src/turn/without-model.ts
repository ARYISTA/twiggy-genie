// Messages that need no language model: a yes to Genie's own question, clearing the cart, and requests that are too
// vague to search for.
import type { Cart } from "@twiggy/contracts";
import {
  agreesToCancel,
  agreesToReplace,
  isConsent,
  isVague,
  onlyChangesQuantity,
  wantsToCancel,
  wantsToClearCart,
} from "../language.ts";
import { readable } from "../roman.js";
import { LINES, sayCancelled, sayPlaced } from "../replies.ts";
import type { ToolOutcome } from "../tools.ts";
import type { TurnContext } from "./context.ts";
import type { Parts } from "./endings.ts";
import { rupees } from "./helpers.ts";
import { limited } from "./limits.ts";
import type { TurnResult } from "./types.ts";

type Known<K extends "pending" | "replacement" | "cancellation"> = NonNullable<TurnContext[K]>;

/** After a yes to a preview. */
async function placeOrder({ c, log, end }: Parts, pending: Known<"pending">): Promise<TurnResult> {
  const { lang, state } = c;
  const { finish, awaitYes } = end;
  // Sent once and never repeated: a lost answer could belong to an order that exists.
  const placed = await log.call("place_order", { confirmation_id: pending.confirmationId });
  if (!placed.ok) {
    const { code, message } = placed.error;
    return code === "UNKNOWN" || code === "INTERNAL"
      ? finish(
          "order_not_confirmed",
          "I could not confirm whether the order went through. Ask me to track your latest order before trying again.",
        )
      : finish("order_not_confirmed", `I did not place the order. ${message} Shall I check your cart again?`);
  }
  if (placed.result.result !== "ORDER_PLACED") return awaitYes(placed.result.preview, true);
  const { order } = placed.result;
  state.spendingLimit = null;
  return finish("order_placed", sayPlaced(lang, order.restaurant.name, rupees(order.total), order.order_id));
}

/** After a yes to the question whether to cancel an order. */
async function cancelOrder({ c, log, end }: Parts, cancellation: Known<"cancellation">): Promise<TurnResult> {
  const { finish } = end;
  const cancelled = await log.call("cancel_order", { order_id: cancellation.orderId });
  if (cancelled.ok) {
    return finish("replied", sayCancelled(c.lang, cancelled.result.restaurant.name));
  }
  const { code, message } = cancelled.error;
  return finish(
    "replied",
    code === "UNKNOWN" || code === "INTERNAL"
      ? "I could not confirm whether the order was cancelled. Ask me to track your latest order."
      : `I did not cancel the order. ${message}`,
  );
}

/** After a yes to the question whether to replace the cart. */
async function replaceCart({ c, log, end }: Parts, replacement: Known<"replacement">): Promise<TurnResult> {
  const { state } = c;
  const { finish, awaitYes } = end;
  // The server compares cart, version and restaurant while it holds the lock, so a changed cart is never replaced.
  const added = await log.call("add_to_cart", {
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
  const previewed = await log.call("preview_order", limited(c, "preview_order", {}));
  return previewed.ok
    ? awaitYes(previewed.result, false, "I replaced your cart.")
    : finish("replied", `I replaced your cart, but it cannot be ordered yet. ${previewed.error.message}`);
}

/** When the whole message asks for an empty cart. */
async function emptyCart({ c, log, checks, end }: Parts): Promise<TurnResult> {
  const { turn, lang } = c;
  const { finish } = end;
  const before = await turn.tools.call("view_cart", {});
  if (before.ok && !before.result.items.length) {
    return finish("replied", "Your cart is already empty.");
  }
  const started = performance.now();
  let cleared: ToolOutcome<Cart>;
  log.emit({ type: "tool_call", tool: "clear_cart", arguments: {} });
  try {
    if (!turn.clearCart) throw new Error("Clearing the cart is not supported here.");
    const result = await turn.clearCart();
    cleared = { ok: true, result, ms: Math.round(performance.now() - started) };
  } catch (error) {
    // The cause can hold database details, so only the log gets it.
    console.error("Clearing the cart failed:", error);
    const failed = { code: "UNKNOWN" as const, message: "The cart could not be cleared." };
    cleared = { ok: false, error: failed, ms: Math.round(performance.now() - started) };
  }
  log.record("clear_cart", {}, cleared);
  if (cleared.ok && !cleared.result.items.length) {
    return finish("replied", LINES.cleared[lang]);
  }
  // The cart is read again, because a lost answer does not show whether it was cleared.
  const now = await checks.cartNow(false);
  return finish("replied", now === "Your cart is empty." ? now : `I could not clear your cart. ${now}`);
}

/**
 * "Make it two" when no dish can be meant: the chat has had no request for food yet, and the cart is empty. The user may
 * have filled the cart on the page, so it is read, but not shown as a step of Genie's.
 */
async function meansNoDish({ turn, text, offeredBefore, askedToReplace }: TurnContext): Promise<boolean> {
  if (!onlyChangesQuantity(text) || askedToReplace || turn.summary) return false;
  if (offeredBefore?.length || turn.state.seen?.length) return false;
  const earlier = turn.history.filter((m) => m.role === "user").map((m) => readable(m.text));
  if (!earlier.every((said) => isVague(said) || onlyChangesQuantity(said))) return false;
  const cart = await turn.tools.call("view_cart", {});
  return cart.ok && !cart.result.items.length;
}

/** Answers the message, or returns null when the model has to. The order of these questions matters. */
export async function answerWithoutModel(parts: Parts): Promise<TurnResult | null> {
  const { turn, text, lang, pending, replacement, cancellation, offeredBefore } = parts.c;
  const { finish } = parts.end;
  if (pending && isConsent(turn.text)) return placeOrder(parts, pending);
  if (cancellation && agreesToCancel(turn.text)) return cancelOrder(parts, cancellation);
  if (replacement && agreesToReplace(turn.text)) return replaceCart(parts, replacement);
  if (wantsToClearCart(text)) return emptyCart(parts);

  // Without the food, no rule can protect the user. A cancellation cannot wait for the answer.
  if (parts.c.allergyUnclear && !wantsToCancel(text)) return finish("replied", LINES.whichAllergy[lang]);

  // Requests that no search can answer get their question straight away. An answer to Genie's own question does not.
  const lastReply = turn.history.findLast((m) => m.role === "assistant")?.text ?? "";
  if (isVague(text) && !lastReply.includes("?")) {
    return finish("replied", LINES.mood[lang]);
  }
  if (parts.c.picking && offeredBefore && !offeredBefore.length && !pending && !parts.c.askedToReplace) {
    return finish("replied", "I have not suggested a dish yet. Which dish, cuisine or price would you like?");
  }
  if (await meansNoDish(parts.c)) return finish("replied", LINES.whichDish[lang]);
  return null;
}
