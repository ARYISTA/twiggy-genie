import { type Order, otherRestaurantSchema, type Preview } from "@twiggy/contracts";
import { dishesIn } from "../allergens.ts";
import type { LlmError } from "../llm/types.ts";
import { plainName } from "../lookups.ts";
import { type Language, LINES, sayCancel, sayFinal, sayReplace } from "../replies.ts";
import { isRequested } from "../requested.ts";
import type { TurnContext } from "./context.ts";
import { type Args, rupees, titleCase } from "./helpers.ts";
import { limited } from "./limits.ts";
import type { ReplyChecks } from "./reply-checks.ts";
import type { ToolLog } from "./tool-log.ts";
import type { Outcome, TurnResult } from "./types.ts";

/** How long a yes counts after Genie asked to replace the cart or to cancel an order. */
const QUESTION_MINUTES = 10;
/** Dishes whose allergens are remembered between messages. */
const MAX_SEEN = 40;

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

/** The ways in which a turn can end. Each writes the reply and what the next message must know. */
export function endings(c: TurnContext, log: ToolLog, checks: ReplyChecks) {
  const { lang, now, state, allergies, lookups, offeredBefore, messages, calls, requested } = c;
  const { allergyNotes, asksForProfile, knownDishes, profileNote } = checks;
  const { emit, trace } = log;

  /** Ends the turn with this reply. `remember` is what the model is told later, when that must be less. */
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

  /** Shows a preview. Only a yes to it in the next message places the order. */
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

  const askToReplace = (args: Args, details: unknown) => {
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

  /** A changed cart is always shown, also when the model forgot to. */
  const showCart = async (before: string) => {
    const previewed = await log.call("preview_order", limited(c, "preview_order", {}));
    return previewed.ok
      ? awaitYes(previewed.result, false, before)
      : finish(
          "replied",
          `I swapped the dish, but the cart cannot be ordered yet. ${previewed.error.message}`,
        );
  };

  return { finish, awaitYes, askToReplace, askToCancel, showCart };
}
export type Endings = ReturnType<typeof endings>;
/** The parts that answer one message together. */
export type Parts = { c: TurnContext; log: ToolLog; checks: ReplyChecks; end: Endings };
