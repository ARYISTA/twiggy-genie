// Orders. Every status, time and "can cancel" comes from the server. The street only shows them.
import { courier, food, route, steam } from "./art.js";
import { go } from "./app.js";
import { refresh } from "./cart.js";
import { cheerDelivery, cheerOrder, hop, mascot } from "./mascot.js";
import { cuisineOf } from "./shops.js";
import { sound } from "./sound.js";
import { alive, isStill, petals, pixels, reveal, scene } from "./stage.js";
import { api, app } from "./state.js";
import { $, dialog, during, fill, h, keepFocus, plural, rupees, time, toast, words } from "./ui.js";

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
/** @type {Record<string, string>} */
const STEP_NAMES = {
  PLACED: "Order placed",
  ACCEPTED: "Restaurant accepted",
  PREPARING: "Preparing food",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
};
/** Twiggy's pose and words for each status. @type {Record<string, [import("./mascot.js").Mood, string]>} */
const REACTIONS = {
  PLACED: ["greet", "Waiting for their yes."],
  ACCEPTED: ["happy", "Cooking starts next."],
  PREPARING: ["cook", "I am keeping an eye on the pan."],
  OUT_FOR_DELIVERY: ["search", "I am watching the road."],
  DELIVERED: ["success", "Dig in!"],
  CANCELLED: ["confused", "Nothing is on its way."],
};
/** @type {[import("@twiggy/contracts").DemoSpeed, string][]} */
const SPEEDS = [
  [1, "Normal"],
  [2, "2×"],
  [5, "5×"],
];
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
  if (!box || (same && (box.childElementCount || $("past").childElementCount))) return;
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
      h("small", null, `Placed ${time(o.placed_at)}${o.demo.accelerated ? ", demo simulation" : ""}`),
    ),
    h(
      "div",
      { class: "end" },
      h("span", { class: `tag ${o.status}` }, words(o.status)),
      h("b", null, rupees(o.total)),
    ),
  );

/** Time until the estimate that the customer got. @param {number} ms */
function countdown(ms) {
  if (ms <= 0) return "Any moment now";
  const s = Math.ceil(ms / 1000);
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return s >= 3600
    ? `${Math.floor(s / 3600)} h ${two(Math.floor((s % 3600) / 60))} min`
    : `${Math.floor(s / 60)}:${two(s % 60)}`;
}
/** Says that the simulation runs, or ran, faster than normal. @param {any} demo */
const demoBadge = ({ accelerated, speed, server_speed }) =>
  accelerated &&
  h(
    "p",
    { class: "demo-badge" },
    `Demo simulation${speed * server_speed > 1 ? `, ${speed * server_speed}× speed` : ""}`,
  );

/** The buttons stay on the page while the rest is drawn again, so they keep the focus. @param {any} order */
function demoControls(order) {
  const id = order.order_id;
  /** The whole control waits, not the button: a disabled button would lose the focus. @param {() => Promise<any>} work */
  const change = (work) =>
    during(el, async () => {
      changes++;
      try {
        const changed = await work();
        showOrders(app.orders.map((o) => (o.order_id === id ? changed : o)));
      } catch (error) {
        // It may have arrived in the meantime, or the answer was lost. The server knows.
        poll();
        throw error;
      } finally {
        changes++;
      }
    });
  const buttons = SPEEDS.map(([speed, label]) =>
    h(
      "button",
      {
        type: "button",
        "data-speed": speed,
        "aria-label": speed === 1 ? "Normal speed" : `${speed} times faster`,
        onclick: () => speed !== order.demo.speed && change(() => api.setSpeed(id, speed)),
      },
      label,
    ),
  );
  const next = h("span");
  const skip = h(
    "button",
    {
      type: "button",
      class: "primary skip",
      onclick: () => {
        const from = order.status;
        return change(() => api.skipStep(id, from));
      },
    },
    next,
  );
  const el = h(
    "section",
    { class: "demo", "aria-label": "Demo simulation" },
    h(
      "div",
      null,
      h("b", null, "Speed up delivery"),
      h(
        "p",
        null,
        "For demos. Skip a simulated step or run them faster. Cancelling closes when cooking starts. The estimate stays the same.",
      ),
    ),
    h(
      "div",
      { class: "speeds" },
      skip,
      h("div", { role: "group", "aria-label": "Simulation speed" }, buttons),
    ),
  );
  return {
    el,
    /** @param {any} now */
    update(now) {
      order = now;
      el.hidden = !running(order);
      const step = STEPS[STEPS.indexOf(order.status) + 1];
      if (step) next.textContent = `Skip to: ${STEP_NAMES[step]}`;
      for (const b of buttons)
        b.setAttribute("aria-pressed", String(Number(b.dataset.speed) === order.demo.speed));
    },
  };
}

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
  const speeds = demoControls(first);
  const el = h("article", { class: "tracker" }, street, text, speeds.el);
  /** The end of a status that the server has already been asked about. */
  let asked = "";
  /** Runs every second. It moves the bar and the countdown, never the status. */
  const tick = () => {
    const now = Date.now();
    const left = text.querySelector(".left");
    if (left) left.textContent = countdown(Date.parse(order.estimated_delivery_at) - now);
    const { stage } = order.demo;
    if (!stage) return;
    const [from, to] = [Date.parse(stage.from), Date.parse(stage.to)];
    const done = to > from ? Math.min(1, Math.max(0, (now - from) / (to - from))) : 1;
    text.querySelector(".steps .now i")?.style.setProperty("--done", done.toFixed(4));
    if (now > to && asked !== stage.to) {
      asked = stage.to;
      poll();
    }
  };
  return {
    el,
    tick,
    /** @param {any} next */
    update(next) {
      const before = order.status;
      order = next;
      const name = next.restaurant.name;
      const at = STEPS.indexOf(next.status);
      const when = new Map(next.history.map((/** @type {any} */ s) => [s.status, s.at]));
      el.dataset.status = next.status;
      const [mood, says] = REACTIONS[next.status] ?? ["idle", ""];
      const twiggy = mascot(mood, 1, { dish: next.items[0]?.name ?? "" });
      speeds.update(next);
      const restore = keepFocus();
      fill(
        text,
        h(
          "header",
          null,
          twiggy,
          h(
            "div",
            { role: "status" },
            h("h3", { class: "display", tabindex: -1 }, HEADLINE[next.status]?.(name) ?? words(next.status)),
            h("p", null, says),
            demoBadge(next.demo),
          ),
          running(next) &&
            h(
              "p",
              { class: "eta" },
              h("small", null, "Estimated arrival (simulated)"),
              h("b", { class: "left" }),
              h("small", null, `around ${time(next.estimated_delivery_at)}`),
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
                i === at && next.demo.stage && h("i", { "aria-hidden": "true" }),
                h("span", null, STEP_NAMES[s]),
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
      restore();
      tick();
      if (before !== next.status) {
        hop(twiggy);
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
  if ($("page-orders").checkVisibility()) cheerDelivery(order.items[0]?.name ?? "", petals());
  else toast(`Your order from ${order.restaurant.name} has arrived.`);
}

/** Goes up around every change of speed, so an older answer cannot undo what the user sees. */
let changes = 0;
function poll() {
  if (!app.profile || app.busy || document.hidden || !app.orders.some(running)) return;
  const mine = app.session;
  const before = changes;
  api
    .orders()
    .then((next) => mine === app.session && before === changes && showOrders(next))
    .catch(() => {});
}
window.setInterval(poll, 5000);
window.setInterval(() => {
  if (document.hidden || !$("page-orders")?.checkVisibility()) return;
  for (const street of streets.values()) street.tick();
}, 1000);
