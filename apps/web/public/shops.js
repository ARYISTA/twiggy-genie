// Restaurants and menus. The server decides what is shown and what can be ordered.
import { food, signature, storefront } from "./art.js";
import { fetching, mascot } from "./mascot.js";
import { go } from "./app.js";
import { addDish, stepper } from "./cart.js";
import { cascade, icon, pixels, scene } from "./stage.js";
import { api, app } from "./state.js";
import { $, during, fill, h, messageOf, plural, rupees, words } from "./ui.js";

/** `cuisine` by restaurant id, so an order can show the right shop. @type {Map<string, Promise<string>>} */
const cuisines = new Map();
/** @param {string} id @returns {Promise<string>} */
export function cuisineOf(id) {
  let known = cuisines.get(id);
  if (!known) {
    known = api.menu(id).then((m) => m.restaurant.cuisine);
    known.catch(() => cuisines.delete(id));
    cuisines.set(id, known);
  }
  return known;
}

const filter = { query: "", cuisine: "", cheap: false, fast: false, spicy: false };
/** Every cuisine in the user's city, from a list without filters. @type {string[]} */
let offered = [];
/** The latest list and the latest menu that were asked for. An older answer is dropped. */
let asked = 0;
let askedMenu = 0;
let typing = 0;

export function shopsPage() {
  Object.assign(filter, { query: "", cuisine: "", cheap: false, fast: false, spicy: false });
  offered = [];
  return h(
    "main",
    { class: "page shops", id: "page-shops" },
    h("h2", { class: "display", tabindex: -1, id: "shops-title" }, "Restaurants"),
    h(
      "form",
      {
        class: "finder",
        role: "search",
        onsubmit: (/** @type {any} */ e) => (e.preventDefault(), clearTimeout(typing), void loadShops()),
      },
      icon("search"),
      h("input", {
        type: "search",
        "aria-label": "Search dishes, cuisines or restaurants",
        placeholder: "Search dishes or restaurants",
        maxlength: 100,
        oninput: (/** @type {any} */ e) => {
          filter.query = e.currentTarget.value.trim();
          clearTimeout(typing);
          typing = window.setTimeout(loadShops, 300);
        },
      }),
    ),
    h("div", { class: "filters", id: "filters" }),
    h("p", { class: "hint", id: "shops-note", role: "status" }),
    h("div", { class: "shop-grid", id: "shop-grid" }),
  );
}
/** @param {string} name @param {boolean} on @param {() => void} toggle @param {any} [art] */
const chip = (name, on, toggle, art) =>
  h(
    "button",
    {
      class: "chip",
      "aria-pressed": String(on),
      onclick: () => {
        toggle();
        drawFilters(name);
        void loadShops();
      },
    },
    art,
    name,
  );
/** @param {string} [focus] */
function drawFilters(focus) {
  const box = $("filters");
  const at = box.scrollLeft;
  // The chosen cuisine is always there, or it could not be switched off.
  const cuisinesShown = [...new Set([...offered, filter.cuisine])].filter(Boolean).sort();
  fill(
    box,
    chip("Spicy", filter.spicy, () => (filter.spicy = !filter.spicy), icon("chilli")),
    chip("Under ₹200", filter.cheap, () => (filter.cheap = !filter.cheap)),
    chip("Within 30 min", filter.fast, () => (filter.fast = !filter.fast), icon("clock")),
    cuisinesShown.length > 0 && h("i", { class: "gap" }),
    cuisinesShown.map((c) =>
      chip(
        c,
        filter.cuisine === c,
        () => (filter.cuisine = filter.cuisine === c ? "" : c),
        pixels(food(signature(c)), 1),
      ),
    ),
  );
  box.scrollLeft = at;
  if (focus) [...box.querySelectorAll("button")].find((b) => b.textContent === focus)?.focus();
}
const bones = (/** @type {number} */ n, /** @type {string} */ cls) =>
  Array.from({ length: n }, () => h("div", { class: `bone ${cls}`, "aria-hidden": "true" }));

export async function loadShops() {
  const mine = ++asked;
  const grid = $("shop-grid");
  if (!offered.length) drawFilters();
  if (!grid.querySelector(".shop"))
    fill(grid, fetching("search", "Genie is checking the kitchens"), bones(6, "shop-bone"));
  grid.setAttribute("aria-busy", "true");
  const plain = !filter.query && !filter.cuisine && !filter.cheap && !filter.fast && !filter.spicy;
  try {
    const [found, every] = await Promise.all([
      api.restaurants({
        query: filter.query,
        cuisine: filter.cuisine,
        max_price: filter.cheap ? 200 : undefined,
        max_eta_minutes: filter.fast ? 30 : undefined,
        min_spice: filter.spicy ? 4 : undefined,
        limit: 20,
      }),
      // The cuisines are not known yet, and a filtered list would not show them all.
      !plain && !offered.length ? api.restaurants({ limit: 20 }) : null,
    ]);
    if (mine !== asked || !grid.isConnected) return;
    for (const r of found.restaurants) cuisines.set(r.id, Promise.resolve(r.cuisine));
    const all = plain ? found : every;
    if (all) {
      offered = [...new Set(all.restaurants.map((r) => r.cuisine))];
      const held = $("filters").contains(document.activeElement) ? document.activeElement?.textContent : null;
      drawFilters(held ?? undefined);
    }
    $("shops-title").textContent = `Open now in ${found.deliver_to.city}`;
    const hidden = found.blocked.count;
    $("shops-note").textContent = [
      `${plural(found.total, "restaurant")}.`,
      hidden ? `${plural(hidden, "dish", "dishes")} left out because of your diet or allergies.` : "",
    ].join(" ");
    const cards = found.restaurants.map((r) => shopCard(r, !plain));
    fill(grid, cards.length ? cards : nothing(found.no_match));
    cascade([...grid.children]);
  } catch (e) {
    if (mine !== asked) return;
    fill(grid, trouble(e, loadShops));
  } finally {
    if (mine === asked) grid.removeAttribute("aria-busy");
  }
}
/** @param {unknown} e @param {() => void} again */
const trouble = (e, again) =>
  h(
    "div",
    { class: "empty" },
    mascot("help"),
    h("p", { class: "display" }, "That did not load"),
    h("p", null, messageOf(e)),
    h("button", { class: "primary", onclick: again }, "Try again"),
  );
/** @param {any} reason */
const nothing = (reason) =>
  h(
    "div",
    { class: "empty" },
    mascot("confused"),
    h("p", { class: "display" }, "No match on this street"),
    h("p", null, reason?.message ?? "Try fewer filters."),
    reason?.alternatives.length > 0 && [
      h("p", null, "You can order these instead:"),
      h(
        "div",
        { class: "others" },
        reason.alternatives.map((/** @type {any} */ d) =>
          h(
            "button",
            { onclick: () => go(`shops/${d.restaurant.id}`) },
            pixels(food(d.name), 1),
            h("span", null, d.name, h("small", null, `${d.restaurant.name}, ${rupees(d.price)}`)),
          ),
        ),
      ),
    ],
  );
/** @param {number} value */
const rating = (value) =>
  h("span", { class: "rating" }, icon("star"), h("span", { class: "unseen" }, "Rating "), value.toFixed(1));

/** @param {any} r @param {boolean} matched whether the dishes answer a search */
function shopCard(r, matched) {
  const eta = Math.min(...r.dishes.map((/** @type {any} */ d) => d.eta?.minutes ?? Infinity));
  return h(
    "a",
    { class: "shop", href: `#/shops/${r.id}` },
    scene("front", storefront(r.cuisine, r.id, r.accepts_orders), 2),
    h(
      "div",
      { class: "about" },
      h("h3", null, r.name),
      h(
        "p",
        { class: "facts" },
        h("span", null, r.cuisine),
        rating(r.rating),
        Number.isFinite(eta) && h("span", null, `${eta} min`),
      ),
      h(
        "ul",
        { class: "tasters", "aria-label": matched ? "Matching dishes" : "Popular dishes" },
        r.dishes
          .slice(0, 2)
          .map((/** @type {any} */ d) =>
            h("li", null, pixels(food(d.name), 1), h("span", null, d.name), h("b", null, rupees(d.price))),
          ),
      ),
    ),
  );
}

// ---------- One menu ----------

export const menuPage = () => h("main", { class: "page menu", id: "page-menu" });
/** The open menu, so that the cart can update its buttons. @type {{ id: string, dishes: any[] } | null} */
let menu = null;

/** @param {string} id */
export async function loadMenu(id) {
  const page = $("page-menu");
  if (menu?.id === id && page.childElementCount) return syncMenu();
  menu = null;
  const back = h("a", { class: "back", href: "#/shops" }, "All restaurants");
  fill(
    page,
    back,
    fetching("cook", "Genie is reading the menu"),
    h("div", { class: "bone banner-bone" }),
    h("div", { class: "dish-grid" }, bones(6, "dish-bone")),
  );
  const mine = ++askedMenu;
  try {
    const found = await api.menu(id);
    if (mine !== askedMenu || !page.isConnected) return;
    const { restaurant: r } = found;
    cuisines.set(r.id, Promise.resolve(r.cuisine));
    const good = found.dishes.filter((d) => d.can_order);
    const rest = found.dishes.filter((d) => !d.can_order);
    menu = { id, dishes: good };
    fill(
      page,
      back,
      h(
        "header",
        { class: "banner" },
        scene("front", storefront(r.cuisine, r.id, r.accepts_orders), (w) => (w > 700 ? 3 : 2)),
        h(
          "div",
          { class: "plaque" },
          h("h2", { class: "display", tabindex: -1 }, r.name),
          h(
            "p",
            { class: "facts" },
            h("span", null, `${r.cuisine}, ${r.city}`),
            rating(r.rating),
            h("span", null, `Open ${r.open_hours}`),
          ),
        ),
      ),
      found.notice && h("p", { class: "problem" }, found.notice),
      !r.accepts_orders && h("p", { class: "problem" }, "This restaurant is closed now."),
      h("div", { class: "dish-grid" }, good.map(dishCard)),
      rest.length > 0 &&
        h(
          "details",
          { class: "not-for-you" },
          h("summary", null, `${plural(rest.length, "dish", "dishes")} you cannot order`),
          h(
            "ul",
            null,
            rest.map((d) =>
              h(
                "li",
                null,
                pixels(food(d.name), 1),
                h(
                  "span",
                  null,
                  h("b", null, d.name),
                  h("small", null, d.problems.map((p) => p.message).join(" ")),
                ),
              ),
            ),
          ),
        ),
    );
    page.querySelector("h2")?.focus({ preventScroll: true });
    cascade([...page.querySelectorAll(".dish-card")]);
    syncMenu();
  } catch (e) {
    if (mine === askedMenu)
      fill(
        page,
        back,
        trouble(e, () => loadMenu(id)),
      );
  }
}
/** The mark that Indian packaging uses, with its meaning in words. @param {string} type */
const mark = (type) =>
  h(
    "span",
    { class: `mark ${type}` },
    h("i"),
    { veg: "Veg", egg: "Egg", nonveg: "Non-veg" }[type] ?? words(type),
  );

/** @param {any} d */
const dishCard = (d) =>
  h(
    "article",
    { class: "dish-card", "data-dish": d.id },
    pixels(food(d.name), 2),
    h(
      "div",
      { class: "about" },
      h("h3", null, d.name),
      h(
        "p",
        { class: "facts" },
        mark(d.veg_type),
        rating(d.rating),
        d.spice_level > 0 &&
          h(
            "span",
            { class: "spice" },
            h("span", { class: "unseen" }, `Spice level ${d.spice_level} of 5`),
            Array.from({ length: d.spice_level }, () => icon("chilli")),
          ),
      ),
      h(
        "p",
        { class: "hint" },
        d.allergens.length
          ? `Contains ${d.allergens.map((/** @type {string} */ a) => words(a).toLowerCase()).join(", ")}.`
          : "No allergens listed.",
        d.eta && ` About ${d.eta.minutes} min.`,
      ),
    ),
    h("div", { class: "buy" }, h("b", { class: "price" }, rupees(d.price)), h("span", { class: "slot" })),
  );

/** Shows on the open menu what is in the cart. */
export function syncMenu() {
  if (!menu || !app.cart) return;
  for (const dish of menu.dishes) {
    const slot = document.querySelector(`[data-dish="${dish.id}"] .slot`);
    if (!slot) continue;
    const item = app.cart.items.find((/** @type {any} */ i) => i.dish_id === dish.id);
    const state = item ? String(item.quantity) : "none";
    if (/** @type {HTMLElement} */ (slot).dataset.state === state) continue;
    /** @type {HTMLElement} */ (slot).dataset.state = state;
    const held = slot.contains(document.activeElement) && document.activeElement?.getAttribute("aria-label");
    fill(
      slot,
      item
        ? stepper(item)
        : h(
            "button",
            {
              class: "primary",
              "data-act": true,
              disabled: app.busy,
              "aria-label": `Add ${dish.name}`,
              onclick: (/** @type {any} */ e) => {
                const button = e.currentTarget;
                void during(button, () => addDish(dish, button));
              },
            },
            "Add",
          ),
    );
    // "Add" becomes minus and plus, and the last minus becomes "Add".
    const buttons = [...slot.querySelectorAll("button")];
    if (held) (buttons.find((b) => b.getAttribute("aria-label") === held) ?? buttons.at(-1))?.focus();
  }
}
/** After a change of the profile, other dishes may be shown. */
export function forgetShops() {
  // Answers that are still on their way were made for the old profile.
  asked++;
  askedMenu++;
  menu = null;
  offered = [];
  const page = $("page-menu");
  if (page) fill(page);
  const grid = $("shop-grid");
  if (grid) fill(grid);
}
