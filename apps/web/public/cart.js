// The live cart and the review before an order. The server computes every price, limit and warning shown here.
import { ApiError } from "./api.js";
import { food } from "./art.js";
import { react } from "./face.js";
import { brand } from "./header.js";
import { mascot } from "./mascot.js";
import { go } from "./nav.js";
import { orderPlaced, showOrders } from "./orders.js";
import { sound } from "./sound.js";
import { fly, icon, pixels, pop, reveal } from "./stage.js";
import { api, app } from "./state.js";
import {
  $,
  announce,
  dialog,
  during,
  fill,
  forgetChoices,
  h,
  keepFocus,
  messageOf,
  plural,
  rupees,
  time,
  toast,
} from "./ui.js";

export const cartPanel = () =>
  h(
    "aside",
    { class: "side", id: "side", "aria-label": "Your cart" },
    h(
      "header",
      null,
      brand(),
      h("h2", { tabindex: -1 }, "Your cart"),
      h("button", { class: "bare close", onclick: () => openCart(false) }, "Close"),
    ),
    h("section", { id: "cart" }),
  );

const wide = matchMedia("(min-width: 1080px)");
/** On small screens the cart is a drawer. @param {boolean} open */
export function openCart(open) {
  const side = $("side");
  if (!side) return;
  side.classList.toggle("open", open);
  $("veil").classList.toggle("shown", open && !wide.matches);
  // A closed drawer must not take the focus.
  side.inert = !open && !wide.matches;
  if (wide.matches) return;
  if (open) side.querySelector("h2").focus({ preventScroll: true });
  else if (document.activeElement === document.body) $("cart-button").focus();
}
wide.addEventListener("change", () => openCart(false));
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !document.querySelector("dialog[open]")) openCart(false);
});

/** Plus and minus for one dish. @param {any} item */
export function stepper(item) {
  const change = (/** @type {number} */ quantity) => (/** @type {any} */ e) =>
    during(e.currentTarget, async () => {
      try {
        changedByHand(await api.setQuantity(app.cart, item.dish_id, quantity));
      } catch (error) {
        await refresh();
        throw error;
      }
    });
  return h(
    "span",
    { class: "stepper" },
    h(
      "button",
      {
        "data-act": true,
        disabled: app.busy,
        "aria-label": `One ${item.name} less`,
        onclick: change(item.quantity - 1),
      },
      "−",
    ),
    h("output", { "aria-label": "Quantity" }, String(item.quantity)),
    h(
      "button",
      {
        "data-act": true,
        disabled: app.busy,
        "aria-label": `One ${item.name} more`,
        onclick: change(item.quantity + 1),
      },
      "+",
    ),
  );
}

const countOf = (/** @type {any} */ cart) =>
  cart?.items.reduce((/** @type {number} */ n, /** @type {any} */ i) => n + i.quantity, 0) ?? 0;
/** The user or Genie changed the cart, and this is the server's answer. Other updates use showCart, without a reaction. @param {any} next */
export function cartChanged(next) {
  const before = app.cart;
  showCart(next);
  if (before && before.cart_id === next.cart_id && before.version === next.version) return;
  const less =
    next.items.length === 0 ||
    (before?.restaurant?.id === next.restaurant?.id && countOf(next) < countOf(before));
  sound.play(less ? "remove_from_cart" : "add_to_cart");
  if (!less) react("happy", "Good choice", 2200);
}
/** The same for a change with the buttons. What Genie does is read aloud from the chat. @param {any} next */
function changedByHand(next) {
  const before = app.cart;
  cartChanged(next);
  announce(whatChanged(before, next));
}
/** @param {any} before @param {any} next */
function whatChanged(before, next) {
  if (!next.items.length) return "Your cart is empty.";
  const quantities = (/** @type {any} */ cart) =>
    new Map((cart?.items ?? []).map((/** @type {any} */ i) => [i.dish_id, i.quantity]));
  const [old, now] = [quantities(before), quantities(next)];
  const more = next.items.find((/** @type {any} */ i) => i.quantity > (old.get(i.dish_id) ?? 0));
  const less = before?.items.find((/** @type {any} */ i) => i.quantity > (now.get(i.dish_id) ?? 0));
  const left = now.get((more ?? less)?.dish_id) ?? 0;
  const what = more ? `Added ${more.name}` : less ? `Removed ${less.name}` : "Cart updated";
  return `${what}${left > (more ? 1 : 0) ? `, now ${left}` : ""}. Cart total ${rupees(next.total)}.`;
}
let shownCount = 0;
export function showCart(/** @type {any} */ next) {
  const restore = keepFocus();
  drawCart(next);
  restore();
}
function drawCart(/** @type {any} */ next) {
  const before = app.cart;
  // Genie's question was about the cart as it was. The server would refuse a yes to it.
  if (before && (before.cart_id !== next.cart_id || before.version !== next.version)) forgetChoices();
  app.cart = next;
  const el = $("cart");
  if (!el) return;
  const cart = next;
  const count = countOf(cart);
  for (const badge of document.querySelectorAll(".cart-count")) {
    badge.textContent = String(count);
    /** @type {HTMLElement} */ (badge).hidden = !count;
    if (count > shownCount) pop(badge);
  }
  shownCount = count;
  $("cart-button").setAttribute(
    "aria-label",
    count ? `Cart ${plural(count, "dish", "dishes")}` : "Cart, empty",
  );
  app.cartShown();
  if (!cart.items.length) {
    fill(
      el,
      h(
        "div",
        { class: "empty" },
        mascot("idle", 2),
        h("p", { class: "display" }, "Nothing cooking yet"),
        h("p", null, "Ask Genie, or pick a dish from a restaurant."),
        h("button", { onclick: () => (openCart(false), go("shops")) }, "See restaurants"),
      ),
    );
    return;
  }
  const old = new Map((before?.items ?? []).map((/** @type {any} */ i) => [i.dish_id, i.quantity]));
  const lines = cart.items.map((/** @type {any} */ i) =>
    h(
      "li",
      { "data-line": i.dish_id },
      pixels(food(i.name), 1),
      h("span", { class: "dish" }, i.name, h("small", null, `${rupees(i.unit_price)} each`)),
      h("span", { class: "money" }, rupees(i.line_total)),
      stepper(i),
    ),
  );
  fill(
    el,
    h("p", { class: "from" }, icon("shops"), cart.restaurant.name),
    h("ul", { class: "lines" }, lines),
    cart.budget && budgetBar(cart.total, cart.budget),
    h("p", { class: "total" }, h("span", null, "Total"), h("strong", null, rupees(cart.total))),
    cart.eta && h("p", { class: "hint" }, `Arrives in about ${cart.eta.minutes} min (simulated).`),
    cart.problems.map((/** @type {any} */ p) => h("p", { class: "problem" }, p.message)),
    cart.needs_additional_confirmation &&
      !cart.problems.length &&
      h("p", { class: "note" }, "This is a large order, so you confirm it twice."),
    h(
      "div",
      { class: "actions" },
      h(
        "button",
        {
          class: "primary wide",
          "data-act": true,
          "data-blocked": cart.problems.length > 0,
          disabled: app.busy || cart.problems.length > 0,
          onclick: (/** @type {any} */ e) =>
            during(e.currentTarget, async () => reviewOrder(await api.preview())),
        },
        "Review order",
      ),
      h(
        "button",
        {
          class: "bare",
          "data-act": true,
          disabled: app.busy,
          onclick: (/** @type {any} */ e) =>
            during(e.currentTarget, async () => changedByHand(await api.clearCart())),
        },
        "Clear cart",
      ),
    ),
  );
  if (before)
    cart.items.forEach(
      (/** @type {any} */ i, /** @type {number} */ n) => !old.has(i.dish_id) && reveal(lines[n]),
    );
}
/** @param {number} total @param {number} budget */
function budgetBar(total, budget) {
  const bar = h("i");
  bar.style.width = `${Math.min(100, (total / budget) * 100)}%`;
  return h(
    "div",
    { class: `budget ${total > budget ? "over" : ""}` },
    h("span", { "aria-hidden": "true" }, bar),
    h("small", null, `${rupees(total)} of your ${rupees(budget)} budget`),
  );
}

/**
 * Adds one dish. A cart holds one restaurant, so for another one the server refuses and the user is asked first.
 * @param {any} dish @param {any} from the button, where the flying dish starts
 */
export async function addDish(dish, from) {
  const { cart } = app;
  // Taken now, because the button is replaced when the cart changes.
  const start = from.getBoundingClientRect();
  const land = () =>
    fly(
      start,
      wide.matches ? document.querySelector(`[data-line="${dish.id}"] .pixels`) : $("cart-button"),
      food(dish.name),
    );
  try {
    const next = await api.addDish(dish.id, {
      ...(cart.cart_id && { expected: { cart_id: cart.cart_id, version: cart.version } }),
    });
    changedByHand(next);
    land();
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== "CART_HAS_OTHER_RESTAURANT") {
      await refresh();
      throw e;
    }
    askToReplace(dish, /** @type {any} */ (e.details), land);
  }
}
/** @param {any} dish @param {any} other what would leave the cart, read by the server @param {() => void} land */
function askToReplace(dish, other, land) {
  const el = dialog(
    "",
    h("h2", null, "Start a new cart?"),
    h(
      "p",
      null,
      `Your cart is from ${other.restaurant.name}. To add ${dish.name} from ${other.new_restaurant.name}, these leave it:`,
    ),
    h(
      "ul",
      { class: "leaving" },
      other.items.map((/** @type {any} */ i) =>
        h("li", null, pixels(food(i.name), 1), `${i.quantity} × ${i.name}`),
      ),
    ),
    h("p", { class: "error", role: "alert" }),
    h(
      "div",
      { class: "actions" },
      h("button", { onclick: () => el.close() }, "Keep my cart"),
      h(
        "button",
        {
          class: "primary",
          onclick: (/** @type {any} */ e) =>
            during(e.currentTarget, async () => {
              try {
                const next = await api.addDish(dish.id, {
                  replace: true,
                  expected: {
                    cart_id: other.cart_id,
                    version: other.version,
                    restaurant_id: other.new_restaurant.id,
                  },
                });
                el.close();
                changedByHand(next);
                land();
              } catch (error) {
                sound.play("error");
                el.querySelector(".error").textContent = messageOf(error);
                await refresh();
              }
            }),
        },
        "Replace my cart",
      ),
    ),
  );
}

const UNCLEAR = "It is not clear whether the order went through. Check your orders before you try again.";
/** Why an offer cannot be confirmed any more. The server's own words are for programs. @type {Record<string, string | undefined>} */
const OFFER_ENDED = {
  CONFIRMATION_EXPIRED: "This offer has ended, so nothing was ordered. Review your order again to go on.",
  CONFIRMATION_REPLACED:
    "This order was reviewed again somewhere else, so nothing was ordered here. Review it again to go on.",
  CONFIRMATION_INVALID:
    "This offer is no longer valid, so nothing was ordered. Review your order again to go on.",
  CART_CHANGED: "Your cart has changed, so nothing was ordered. Review your order again to go on.",
  PRICE_CHANGED: "A price or a dish has changed, so nothing was ordered. Review your order again to go on.",
};

/** Shows exactly what the server will order. Only the button in this dialog can place it. @param {any} preview @param {boolean} [again] */
function reviewOrder(preview, again = false) {
  sound.play("checkout");
  const el = dialog(
    `receipt ${again ? "again" : ""}`,
    h("h2", null, again ? "Confirm once more" : "Review your order"),
    again &&
      h("p", { class: "note" }, "This is a large order. Nothing is ordered until you confirm it once more."),
    h("p", { class: "from" }, icon("shops"), preview.restaurant.name),
    h(
      "ul",
      { class: "lines" },
      preview.items.map((/** @type {any} */ i) =>
        h(
          "li",
          null,
          pixels(food(i.name), 1),
          h("span", { class: "dish" }, `${i.quantity} × ${i.name}`),
          h("span", { class: "money" }, rupees(i.line_total)),
        ),
      ),
    ),
    h("p", { class: "total" }, h("span", null, "Total"), h("strong", null, rupees(preview.total))),
    h("p", { class: "fact" }, icon("pin"), `${preview.address.line}, ${preview.address.city}`),
    h(
      "p",
      { class: "fact" },
      icon("clock"),
      `About ${preview.eta.minutes} min (simulated). This offer ends at ${time(preview.expires_at)}.`,
    ),
    app.profile.allergens.length > 0 &&
      h(
        "p",
        { class: "hint" },
        "Restaurants list their own allergens and report nothing about cross-contamination. If an allergy is serious, please ask the restaurant.",
      ),
    h("p", { class: "error", role: "alert" }),
    h(
      "div",
      { class: "actions" },
      h("button", { onclick: () => el.close() }, "Not now"),
      h(
        "button",
        {
          class: "primary",
          onclick: async (/** @type {any} */ e) => {
            const button = e.currentTarget;
            const error = el.querySelector(".error");
            const mine = app.session;
            /** What the user can do instead. @param {string} label @param {(e: any) => void} onclick */
            const offer = (label, onclick) => {
              const held = button === document.activeElement;
              const other = h("button", { class: "primary", onclick }, label);
              button.replaceWith(other);
              if (held) other.focus();
            };
            if (button.getAttribute("aria-disabled")) return;
            // This id is used once. After any failure the user needs a new review.
            button.setAttribute("aria-disabled", "true");
            try {
              const result = await api.placeOrder(preview.confirmation_id);
              const closed = !el.open;
              el.close();
              if (result.result === "ADDITIONAL_CONFIRMATION_REQUIRED") {
                // Who closed the first question does not want the second one.
                if (closed) toast("Nothing was ordered. A large order has to be confirmed twice.");
                else reviewOrder(result.preview, true);
              } else {
                toast(`Order placed with ${result.order.restaurant.name}.`);
                openCart(false);
                go("orders");
                await refresh();
                return orderPlaced();
              }
            } catch (failure) {
              // Signed out in the meantime. The page already says so.
              if (mine !== app.session) return;
              sound.play("error");
              const { status = 0, code = "" } = failure instanceof ApiError ? failure : {};
              const unclear = status === 0 || status >= 500 || code === "CONFIRMATION_USED";
              const message = unclear ? UNCLEAR : (OFFER_ENDED[code] ?? messageOf(failure));
              error.textContent = message;
              if (unclear) offer("See my orders", () => (el.close(), openCart(false), go("orders")));
              else
                offer("Review again", (/** @type {any} */ click) =>
                  during(click.currentTarget, async () => {
                    try {
                      const fresh = await api.preview();
                      if (!el.open) return;
                      el.close();
                      reviewOrder(fresh);
                    } catch (again) {
                      sound.play("error");
                      error.textContent = messageOf(again);
                    }
                  }),
                );
              const closed = !el.open;
              await refresh();
              // After the refresh, whose own message about a lost connection would replace this one.
              if ((closed || !el.open) && mine === app.session) toast(message);
              return;
            }
            await refresh();
          },
        },
        `Place order for ${rupees(preview.total)}`,
      ),
    ),
  );
}

/** Loads the cart and the orders again. */
export async function refresh() {
  const mine = app.session;
  if (!app.profile) return;
  try {
    const [c, o] = await Promise.all([api.cart(), api.orders()]);
    if (mine !== app.session) return;
    showCart(c);
    showOrders(o);
  } catch (e) {
    if (mine === app.session) toast(messageOf(e));
  }
}
app.refresh = refresh;
