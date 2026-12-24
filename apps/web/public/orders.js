// Orders. Every status, time and "can cancel" comes from the server. The street only shows them.
import { courier, food, route, steam } from "./art.js";
import { go } from "./app.js";
import { refresh } from "./cart.js";
import { cheerDelivery, cheerOrder, mascot } from "./mascot.js";
import { cuisineOf } from "./shops.js";
import { sound } from "./sound.js";
import { alive, isStill, petals, pixels, reveal, scene } from "./stage.js";
import { api, app } from "./state.js";
import { $, dialog, during, fill, h, plural, rupees, time, toast, words } from "./ui.js";

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const running = (/** @type {any} */ o) => !["DELIVERED", "CANCELLED"].includes(o.status);
/** @type {Record<string, (name: string) => string>} */
const HEADLINE = {
  PLACED: (name) => `${name} has your order`,
  ACCEPTED: (name) => `${name} said yes`,
  PREPARING: () => "Your food is cooking",
  OUT_FOR_DELIVERY: () => "On the way to you",
  DELIVERED: () => "Delivered. Enjoy your meal",
  CANCELLED: () => "This order was cancelled",
};

export const ordersPage = () =>
  h(
    "main",
    { class: "page orders", id: "page-orders" },
    h("h2", { class: "display", tabindex: -1 }, "Your orders"),
    h("div", { id: "tracking" }),
    h("div", { id: "past" }),
  );

/** Orders with a street of their own, by id. They are kept, so that the courier can move from one place to the next. @type {Map<string, any>} */
const streets = new Map();
/** Orders that were still running when this page was opened stay large until the page is left. @type {Set<string>} */
const followed = new Set();

export function showOrders(/** @type {any[]} */ next) {
  const same = JSON.stringify(next) === JSON.stringify(app.orders);
  app.orders = next;
  const box = $("tracking");
  // Drawing again would take the focus from a button.
  if (!box || (same && $("past").childElementCount)) return;
  const active = next.filter(running);
  active.forEach((o) => followed.add(o.order_id));
  for (const badge of document.querySelectorAll(".order-count")) {
    badge.textContent = String(active.length);
    /** @type {HTMLElement} */ (badge).hidden = !active.length;
  }
  const large = next.filter((o) => followed.has(o.order_id));
  for (const [id, street] of streets)
    if (!large.some((o) => o.order_id === id)) (street.el.remove(), streets.delete(id));
  large.forEach((order, i) => {
    let street = streets.get(order.order_id);
    if (!street?.el.isConnected) {
      streets.set(order.order_id, (street = tracker(order)));
      box.insertBefore(street.el, box.children[i] ?? null);
      reveal(street.el);
    }
    street.update(order);
  });
  const past = next.filter((o) => !followed.has(o.order_id));
  fill(
    $("past"),
    past.length > 0 && [
      large.length > 0 && h("h3", null, "Earlier orders"),
      h("ul", { class: "history" }, past.map(pastOrder)),
    ],
    !next.length &&
      h(
        "div",
        { class: "empty" },
        h("div", { class: "duo" }, mascot("idle"), pixels(courier({ parked: true }), 2)),
        h("p", { class: "display" }, "No deliveries yet"),
        h("p", null, "Your orders appear here, with the way from the kitchen to your door."),
        h("button", { class: "primary", onclick: () => go("genie") }, "Ask Genie"),
      ),
  );
}
/** Called when the user leaves the page: finished orders move to the list. */
export function leaveOrders() {
  if (!followed.size) return;
  for (const o of app.orders) if (!running(o)) followed.delete(o.order_id);
  const { orders } = app;
  app.orders = [];
  showOrders(orders);
}
export function resetOrders() {
  streets.clear();
  followed.clear();
}
const itemsOf = (/** @type {any} */ o) =>
  o.items.map((/** @type {any} */ i) => `${i.quantity} × ${i.name}`).join(", ");

const pastOrder = (/** @type {any} */ o) =>
  h(
    "li",
    { class: o.status === "CANCELLED" ? "off" : "" },
    pixels(food(o.items[0]?.name ?? ""), 1),
    h(
      "div",
      null,
      h("b", null, o.restaurant.name),
      h("p", null, itemsOf(o)),
      h("small", null, `Placed ${time(o.placed_at)}`),
    ),
    h(
      "div",
      { class: "end" },
      h("span", { class: `tag ${o.status}` }, words(o.status)),
      h("b", null, rupees(o.total)),
    ),
  );

/** One order as a street from the kitchen to the door. @param {any} first */
function tracker(first) {
  let order = first;
  let cuisine = "";
  /** @type {{ w: number, k: number } | null} */
  let size = null;
  const id = first.restaurant.id;
  const view = () =>
    route(cuisine, id, { open: order.status !== "CANCELLED", home: order.status === "DELIVERED" });
  const rides = () => order.status === "OUT_FOR_DELIVERY";
  const waits = () => !["OUT_FOR_DELIVERY", "DELIVERED"].includes(order.status);
  let moving = false;
  const rider = alive((f) => courier({ frame: rides() || moving ? f : 0, parked: waits() }), 2, "rider");
  const smoke = alive((f) => (order.status === "PREPARING" ? steam(f) : null), 2, "smoke");
  const street = scene("street", view(), (w) => (w > 900 ? 3 : 2));
  street.append(smoke, rider);
  // The restaurant waits, the middle of the road is "on the way", the door is "delivered". Nothing in between is claimed.
  const place = () => {
    if (!size) return;
    const { w, k } = size;
    const x = waits() ? (w < 260 ? 34 : 92) : rides() ? w / 2 - 30 : w - (w < 260 ? 74 : 118);
    rider.style.width = `${60 * k}px`;
    rider.style.height = `${48 * k}px`;
    rider.style.transform = `translateX(${Math.round(x) * k}px)`;
    smoke.style.width = `${16 * k}px`;
    smoke.style.height = `${24 * k}px`;
    smoke.style.transform = `translateX(${72 * k}px)`;
    smoke.style.bottom = `${88 * k}px`;
  };
  street.addEventListener("drawn", (/** @type {any} */ e) => {
    size = e.detail;
    place();
    // From here on it drives. The first time it is simply there.
    requestAnimationFrame(() => rider.classList.add("drives"));
  });
  rider.addEventListener("transitionend", () => (moving = false));
  void cuisineOf(id).then(
    (c) => ((cuisine = c), street.repaint(view())),
    () => {},
  );
  const text = h("div", { class: "told" });
  const el = h("article", { class: "tracker" }, street, text);
  return {
    el,
    /** @param {any} next */
    update(next) {
      const before = order.status;
      order = next;
      const name = next.restaurant.name;
      const at = STEPS.indexOf(next.status);
      const when = new Map(next.history.map((/** @type {any} */ s) => [s.status, s.at]));
      el.dataset.status = next.status;
      fill(
        text,
        h(
          "header",
          null,
          h(
            "div",
            { role: "status" },
            h("h3", { class: "display" }, HEADLINE[next.status]?.(name) ?? words(next.status)),
          ),
          running(next) &&
            h(
              "p",
              { class: "eta" },
              h("small", null, "Expected (simulated)"),
              h("b", null, time(next.estimated_delivery_at)),
            ),
        ),
        at >= 0 &&
          h(
            "ol",
            { class: "steps" },
            STEPS.map((s, i) =>
              h(
                "li",
                { class: i < at ? "done" : i === at ? "now" : "", "aria-current": i === at && "step" },
                h("span", null, words(s)),
                h("small", null, when.has(s) ? time(when.get(s)) : ""),
              ),
            ),
          ),
        h(
          "footer",
          null,
          h("p", null, h("b", null, name), h("br"), itemsOf(next)),
          h("b", { class: "price" }, rupees(next.total)),
          next.can_cancel &&
            h(
              "button",
              { "data-act": true, disabled: app.busy, onclick: () => askToCancel(next) },
              "Cancel order",
            ),
        ),
      );
      if (before !== next.status) {
        moving = !isStill() && waits() === false;
        if (["DELIVERED", "CANCELLED"].includes(next.status)) street.repaint(view());
        courier({ parked: waits() }).paintOn(rider);
        smoke.hidden = next.status !== "PREPARING";
        place();
        if (next.status === "DELIVERED") delivered(next);
      } else smoke.hidden = next.status !== "PREPARING";
    },
  };
}
function askToCancel(/** @type {any} */ order) {
  const el = dialog(
    "",
    mascot("confused"),
    h("h2", null, "Cancel this order?"),
    h(
      "p",
      null,
      `${order.restaurant.name}, ${plural(order.items.length, "dish", "dishes")} for ${rupees(order.total)}.`,
    ),
    h(
      "div",
      { class: "actions" },
      h("button", { onclick: () => el.close() }, "Keep it"),
      h(
        "button",
        {
          class: "danger",
          onclick: (/** @type {any} */ e) =>
            during(e.currentTarget, async () => {
              try {
                await api.cancelOrder(order.order_id);
                toast("Order cancelled.");
              } finally {
                el.close();
                await refresh();
              }
            }),
        },
        "Cancel order",
      ),
    ),
  );
}
/** An order exists now: the server said so, and app.orders has been loaded again. */
export function orderPlaced() {
  sound.play("order_success");
  const dishes = app.orders[0]?.items.map((/** @type {any} */ i) => i.name) ?? [];
  cheerOrder(app.orders.length === 1, dishes, petals());
}
/** The status from the server became DELIVERED while this app was open. @param {any} order */
function delivered(order) {
  sound.play("order_delivered");
  // Not visible when another page or the landing page is shown.
  if ($("page-orders").checkVisibility()) cheerDelivery(order.items[0]?.name ?? "");
  else toast(`Your order from ${order.restaurant.name} has arrived.`);
}

window.setInterval(() => {
  if (!app.profile || app.busy || document.hidden || !app.orders.some(running)) return;
  const mine = app.session;
  api
    .orders()
    .then((next) => mine === app.session && showOrders(next))
    .catch(() => {});
}, 5000);
