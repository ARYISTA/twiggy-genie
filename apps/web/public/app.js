// Starts the web app, and decides which page is shown.
import { ApiError } from "./api.js";
import { courier, genie, shop } from "./art.js";
import { cartPanel, openCart, showCart } from "./cart.js";
import { chatPage, CONNECTION, openChat } from "./chat.js";
import { waitUntilReady } from "./connect.js";
import { leaveOrders, ordersPage, resetOrders, showOrders } from "./orders.js";
import { openSettings, showLimits } from "./profile.js";
import { loadMenu, loadShops, menuPage, shopsPage } from "./shops.js";
import { alive, icon, pixels, reveal } from "./stage.js";
import { api, app, draft, keepDraft, store, TOKEN } from "./state.js";
import { $, fill, h, messageOf, toast } from "./ui.js";
import { showForm, showLanding } from "./welcome.js";

const root = /** @type {HTMLElement} */ (document.getElementById("app"));

// ---------- Pages. The address after # names the page, so Back and links work. ----------

const PAGES = /** @type {const} */ ([
  ["genie", "Genie", "chat"],
  ["shops", "Restaurants", "shops"],
  ["orders", "Orders", "orders"],
]);
const here = () => location.hash.replace(/^#\/?/, "");
let current = "";

/** @param {string} path */
export function go(path) {
  if (here() === path) return;
  location.hash = `#/${path}`;
}
window.addEventListener("hashchange", () => {
  if (app.options) show();
});

function show() {
  const path = here();
  if (!app.profile) {
    const form = path === "try" || path === "signup" || path === "login" ? path : null;
    document.title = form ? "Twiggy Genie: start" : "Twiggy Genie: order food by chatting";
    window.scrollTo(0, 0);
    return form ? showForm(root, form) : showLanding(root);
  }
  const [name = "", id = ""] = path.split("/");
  const page =
    name === "shops" && /^R\d{3}$/.test(id) ? "menu" : (PAGES.find(([p]) => p === name)?.[0] ?? "genie");
  const changed = page !== current;
  if (current === "orders" && changed) leaveOrders();
  current = page;
  for (const p of ["genie", "shops", "menu", "orders"]) $(`page-${p}`).hidden = p !== page;
  for (const link of document.querySelectorAll("[data-page]"))
    if (/** @type {HTMLElement} */ (link).dataset.page === (page === "menu" ? "shops" : page))
      link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  document.title = `${{ genie: "Genie", shops: "Restaurants", menu: "Menu", orders: "Orders" }[page]} | Twiggy Genie`;
  openCart(false);
  const el = $(`page-${page}`);
  if (page === "menu") {
    if (changed) el.scrollTop = 0;
    void loadMenu(id);
  } else if (page === "shops" && !el.querySelector(".shop, .shop-grid .empty")) void loadShops();
  if (!changed) return;
  reveal(el);
  if (page === "genie") $("log").scrollTop = $("log").scrollHeight;
  el.querySelector("h2")?.focus({ preventScroll: true });
}

/** The signed-in app. */
export async function enter() {
  const mine = ++app.session;
  const [p, c, o] = await Promise.all([api.profile(), api.cart(), api.orders()]);
  if (mine !== app.session) return;
  app.profile = p;
  app.cart = null;
  app.orders = [];
  current = "";
  resetOrders();
  const links = () =>
    PAGES.map(([id, name, art]) =>
      h(
        "a",
        { href: `#/${id}`, "data-page": id },
        icon(art, 1),
        name,
        id === "orders" && h("b", { class: "count order-count", hidden: true }),
      ),
    );
  fill(
    root,
    h(
      "div",
      { class: "shell" },
      h(
        "header",
        { class: "bar" },
        h(
          "h1",
          null,
          h(
            "a",
            { class: "logo", href: "#/genie" },
            pixels(genie().cut(10, 0, 40, 38), 1),
            h("span", null, "Twiggy Genie"),
          ),
        ),
        h("nav", { class: "main-nav", "aria-label": "Pages" }, links()),
        h("button", { class: "limits", id: "limits", onclick: openSettings, title: "Change your profile" }),
        h(
          "button",
          { class: "cart-button", id: "cart-button", onclick: () => openCart(true) },
          icon("cart"),
          h("span", null, "Cart"),
          h("b", { class: "count cart-count", hidden: true }),
        ),
      ),
      chatPage(),
      shopsPage(),
      menuPage(),
      ordersPage(),
      h("div", { id: "veil", onclick: () => openCart(false) }),
      cartPanel(),
    ),
  );
  showLimits();
  showCart(c);
  showOrders(o);
  if (!/^(genie|shops|orders)/.test(here())) history.replaceState(null, "", "#/genie");
  show();
  await openChat();
}
/** @param {string} path */
function leave(path) {
  app.session++;
  app.profile = app.cart = null;
  app.orders = [];
  app.busy = false;
  document.querySelectorAll("dialog").forEach((d) => d.close());
  if (here() === path) show();
  else go(path);
}
app.signedOut = () => {
  leave("login");
  toast("Please log in again.");
};
export async function signOut() {
  await api.logOut();
  store.clear();
  leave("");
}

// ---------- Start ----------

const STAGES = /** @type {const} */ (["connecting", "waking", "database", "ready"]);

/** The waiting screen. Only its status changes, so that typing is not interrupted. */
function waitingScreen() {
  /** @type {import("./connect.js").ConnectionState} */
  let now = "connecting";
  const status = h("div", { class: "status", role: "status" });
  const stages = h("ol", { class: "steps", "aria-hidden": "true" });
  const retry = h("div");
  // The shutters go up when the kitchen is ready.
  const kitchen = h("div", { class: "kitchen", "aria-hidden": "true" });
  const el = h(
    "main",
    { class: "waiting-room" },
    kitchen,
    status,
    stages,
    retry,
    h(
      "label",
      null,
      "What do you feel like eating?",
      h("textarea", {
        rows: 2,
        maxlength: 1000,
        placeholder: "Something spicy under ₹300",
        value: draft(),
        oninput: (/** @type {any} */ e) => keepDraft(e.currentTarget.value),
      }),
      h("small", { class: "hint" }, "Type now if you like. Your message will be waiting in the chat."),
    ),
  );
  /** @param {import("./connect.js").ConnectionState} state @param {string} [why] */
  const show = (state, why) => {
    now = state;
    const at = STAGES.findIndex((s) => s === state);
    fill(
      kitchen,
      pixels(shop("South Indian", "waiting", { open: state === "ready" }), 2),
      alive(
        (f) =>
          genie(now === "failed" ? "sorry" : now === "ready" ? "happy" : "think", {
            frame: now === "failed" ? 0 : f >> 1,
            blink: f % 19 === 0,
          }),
        2,
      ),
      pixels(courier({ parked: true }), 2),
    );
    fill(
      status,
      h("h1", { class: "display" }, CONNECTION[state][0]),
      h("p", null, why ?? CONNECTION[state][1]),
    );
    fill(
      stages,
      STAGES.map((s, i) =>
        h("li", { class: i < at ? "done" : i === at ? "now" : "" }, h("span", null, CONNECTION[s][0])),
      ),
    );
    fill(retry, state === "failed" && h("button", { class: "primary", onclick: begin }, "Try again"));
  };
  return { el, show };
}

async function begin() {
  const screen = waitingScreen();
  let shown = false;
  const uncover = () => {
    if (!shown) fill(root, screen.el);
    shown = true;
  };
  // A quick start goes straight to the page, without a flash of this screen.
  const soon = window.setTimeout(uncover, 500);
  try {
    if (!(await waitUntilReady({ onState: (state) => screen.show(state) }))) return uncover();
    app.options = await api.options();
    // Long enough to be read.
    if (shown) await new Promise((resolve) => setTimeout(resolve, 500));
    clearTimeout(soon);
    if (store.getItem(TOKEN)) await enter();
    else {
      app.session++;
      show();
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
    screen.show("failed", messageOf(e));
    uncover();
  } finally {
    clearTimeout(soon);
  }
}
void begin();
