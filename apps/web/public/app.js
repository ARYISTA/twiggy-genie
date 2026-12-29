// Starts the web app, and decides which page is shown.
import { ApiError } from "./api.js";
import { courier, shop } from "./art.js";
import { cartPanel, openCart, showCart } from "./cart.js";
import { chatPage, CONNECTION, openChat } from "./chat.js";
import { waitUntilReady } from "./connect.js";
import { brand, soundButton } from "./header.js";
import { mascot } from "./mascot.js";
import { go, here, home, isHome } from "./nav.js";
import { leaveOrders, ordersPage, resetOrders, showOrders } from "./orders.js";
import { openSettings, showLimits } from "./profile.js";
import { loadMenu, loadShops, menuPage, shopsPage } from "./shops.js";
import { icon, pixels, reveal, settle } from "./stage.js";
import { api, app, draft, keepDraft, store, TOKEN } from "./state.js";
import { $, dialog, fill, h, messageOf, toast } from "./ui.js";
import { quiet, render, resetVoice } from "./voice.js";
import { showForm, showLanding } from "./welcome.js";

const root = /** @type {HTMLElement} */ (document.getElementById("app"));

// ---------- Pages ----------

const PAGES = /** @type {const} */ ([
  ["genie", "Genie", "chat"],
  ["shops", "Restaurants", "shops"],
  ["orders", "Orders", "orders"],
]);
let current = "";
/** Where the chat's back button leads on a phone. */
let behind = "shops";
window.addEventListener("hashchange", () => {
  if (app.options) show();
});

let shownBefore = false;
function show() {
  const path = here();
  const form = path === "try" || path === "signup" || path === "login" ? path : null;
  const atHome = !path || (!app.profile && !form);
  const arrived = shownBefore;
  shownBefore = true;
  if (atHome || (path && !/^genie\b/.test(path))) quiet();
  if (atHome !== isHome()) settle(atHome ? root : home);
  root.hidden = atHome;
  home.hidden = !atHome;
  if (atHome) {
    if (current === "orders") leaveOrders();
    if (app.profile) openCart(false);
    current = behind = "";
    document.title = "Twiggy Genie: order food by chatting";
    window.scrollTo(0, 0);
    return showLanding(home, arrived, signOut);
  }
  fill(home);
  render();
  if (!app.profile) {
    document.title = "Twiggy Genie: start";
    window.scrollTo(0, 0);
    return showForm(root, /** @type {any} */ (form), enter);
  }
  const [name = "", id = ""] = path.split("/");
  const page =
    name === "shops" && /^R\d{3}$/.test(id) ? "menu" : (PAGES.find(([p]) => p === name)?.[0] ?? "genie");
  const changed = page !== current;
  if (page !== "genie") behind = path;
  if (current === "orders" && changed) leaveOrders();
  current = page;
  for (const p of ["genie", "shops", "menu", "orders"]) {
    const el = $(`page-${p}`);
    if (p !== page && !el.hidden) settle(el);
    el.hidden = p !== page;
  }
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
async function enter() {
  const mine = ++app.session;
  const [p, c, o] = await Promise.all([api.profile(), api.cart(), api.orders()]);
  if (mine !== app.session) return;
  app.profile = p;
  app.cart = null;
  app.orders = [];
  current = "";
  behind = "shops";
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
  const homeTab = h("a", { class: "home-tab", href: "#/" }, icon("home"), "Home");
  fill(
    root,
    h(
      "div",
      { class: "shell" },
      h(
        "header",
        { class: "bar" },
        h(
          "button",
          { class: "back", id: "back", title: "Back", onclick: () => go(behind) },
          icon("back"),
          h("span", { class: "unseen" }, "Back"),
        ),
        h("h1", null, brand()),
        h("nav", { class: "main-nav", "aria-label": "Pages" }, homeTab, links()),
        h("button", {
          class: "limits",
          id: "limits",
          onclick: () => openSettings(signOut),
          title: "Change your profile",
        }),
        h(
          "button",
          { class: "log-out", title: "Log out", onclick: signOut },
          icon("exit"),
          h("span", null, "Log out"),
        ),
        soundButton(),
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
  if (!/^(genie|shops|orders|$)/.test(here())) history.replaceState(null, "", "#/genie");
  show();
  await openChat();
}
/** @param {string} path */
function leave(path) {
  resetVoice();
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
async function logOut() {
  await api.logOut();
  store.clear();
  leave("");
}
/** A test user has no password, so logging out is final for them, and they are asked first. */
function signOut() {
  if (app.profile.email) return void logOut();
  const el = dialog(
    "leave",
    h("h2", null, "Log out of this test user?"),
    h("p", null, "It has no email or password, so you cannot come back to its cart, orders and chat."),
    h(
      "div",
      { class: "actions" },
      h("button", { type: "button", onclick: () => el.close() }, "Stay"),
      h("button", { type: "button", class: "danger", onclick: () => (el.close(), void logOut()) }, "Log out"),
    ),
  );
}

// ---------- A phone's keyboard ----------

const view = window.visualViewport;
const touch = matchMedia("(pointer: coarse)");
/** The most height that was seen for each width, which is the screen without a keyboard. @type {Map<number, number>} */
const tallest = new Map();
/**
 * Some browsers lay the keyboard over the page, others make the page smaller. The app always takes the part that can be
 * seen, so its header and its message box stay there.
 */
function fit() {
  const { style, classList } = document.documentElement;
  if (!view || !touch.matches) return void style.removeProperty("--view");
  // Zoomed in with two fingers, the visible part says nothing about the keyboard.
  if (view.scale > 1.05) return;
  const width = Math.round(view.width);
  const most = Math.max(view.height, tallest.get(width) ?? 0);
  tallest.set(width, most);
  const field = document.activeElement?.matches("textarea, select, input:not([type=radio], [type=checkbox])");
  const typing = Boolean(field) && view.height < most * 0.8;
  classList.toggle("typing", typing);
  classList.toggle("tight", typing && view.height < 300);
  style.setProperty("--view", `${view.height}px`);
  style.setProperty("--view-top", `${typing ? view.offsetTop : 0}px`);
}
for (const event of ["resize", "scroll"]) view?.addEventListener(event, fit);
for (const event of ["focusin", "focusout"]) document.addEventListener(event, fit);
fit();

// ---------- Start ----------

const STAGES = /** @type {const} */ (["connecting", "waking", "database", "ready"]);

/** @type {Record<import("./connect.js").ConnectionState, import("./art.js").Mood>} */
const FEELS = { connecting: "search", waking: "idle", database: "cook", ready: "happy", failed: "help" };

/** The waiting screen. Only its status changes, so that typing is not interrupted. */
function waitingScreen() {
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
    // Only where the chat comes next. A visitor sees the home page first.
    store.getItem(TOKEN) &&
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
    const at = STAGES.findIndex((s) => s === state);
    fill(
      kitchen,
      pixels(shop("South Indian", "waiting", { open: state === "ready" }), 2),
      mascot(FEELS[state]),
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
