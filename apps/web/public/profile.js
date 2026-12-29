// The form for where and how someone eats: for sign-up, a trial and the settings.
import { loadShops, forgetShops } from "./shops.js";
import { refresh } from "./cart.js";
import { newChat } from "./chat.js";
import { brand } from "./header.js";
import { api, app, defaultAddress } from "./state.js";
import { $, DIET, dialog, during, fill, h, rupees, toast, words } from "./ui.js";

const EATS = /** @type {Record<string, string>} */ ({
  veg: "No meat, fish or egg",
  jain: "Vegetarian, no root vegetables",
  eggetarian: "Vegetarian, and egg",
  nonveg: "Everything",
});

/** @param {any} [current] */
export function profileFields(current) {
  const { options } = app;
  const address = current?.addresses.find((/** @type {any} */ a) => a.is_default);
  const other = (current?.allergens ?? []).filter(
    (/** @type {string} */ a) => !options.allergens.includes(a),
  );
  const city = address?.city ?? current?.city;
  const diet = current?.diet ?? options.diets[0];
  return [
    h(
      "fieldset",
      null,
      h("legend", null, "What do you eat?"),
      h(
        "div",
        { class: "diets" },
        options.diets.map((/** @type {string} */ d) =>
          h(
            "label",
            { class: "tile" },
            h("input", { type: "radio", name: "diet", value: d, checked: d === diet }),
            h("span", { class: `mark ${d}` }, h("i")),
            h("b", null, DIET[d] ?? words(d)),
            h("small", null, EATS[d]),
          ),
        ),
      ),
    ),
    h(
      "fieldset",
      null,
      h("legend", null, "Any allergies?"),
      h(
        "div",
        { class: "checks" },
        options.allergens.map((/** @type {string} */ a) =>
          h(
            "label",
            { class: "chip" },
            h("input", {
              type: "checkbox",
              name: "allergens",
              value: a,
              checked: current?.allergens.includes(a),
            }),
            words(a),
          ),
        ),
      ),
      h(
        "details",
        { open: other.length > 0 },
        h("summary", null, "Something else"),
        h(
          "label",
          null,
          "Other allergies, separated by commas",
          h("input", { name: "other", maxlength: 200, value: other.join(", ") }),
          h(
            "small",
            { class: "hint" },
            "Restaurants do not report other allergens. With one of those, no dish can be verified or ordered.",
          ),
        ),
      ),
    ),
    h(
      "div",
      { class: "pair" },
      h(
        "label",
        null,
        "City",
        h(
          "select",
          { name: "city" },
          options.cities.map((/** @type {any} */ c) => h("option", { selected: c.name === city }, c.name)),
        ),
      ),
      h(
        "label",
        null,
        "Budget for one order in ₹",
        h("input", {
          name: "budget",
          type: "number",
          min: 1,
          max: 1000000,
          step: 1,
          inputmode: "numeric",
          placeholder: "No limit",
          value: current?.budget ?? "",
        }),
      ),
    ),
    h(
      "label",
      null,
      "Delivery address",
      h("input", {
        name: "line",
        required: true,
        maxlength: 200,
        autocomplete: "street-address",
        placeholder: "Flat, street, area",
        value: address?.line ?? "",
      }),
      h(
        "small",
        { class: "hint" },
        "Delivery times are simulated and measured from the centre of your city.",
      ),
    ),
  ];
}
/** @param {HTMLFormElement} form */
export function readProfile(form) {
  const data = new FormData(form);
  const text = (/** @type {string} */ name) => String(data.get(name) ?? "").trim();
  const other = text("other")
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  const { name: city, lat, lng } = app.options.cities.find((/** @type {any} */ c) => c.name === text("city"));
  return {
    profile: {
      city,
      diet: /** @type {import("@twiggy/contracts").Diet} */ (text("diet")),
      allergens: [...new Set([...data.getAll("allergens").map(String), ...other])],
      budget: text("budget") ? Number(text("budget")) : null,
    },
    address: { label: "Home", line: text("line"), city, lat, lng },
  };
}

/** The rules that Genie keeps to, always visible in the header. */
export function showLimits() {
  const { profile } = app;
  fill(
    $("limits"),
    h("span", { class: `mark ${profile.diet}` }, h("i")),
    h("strong", null, DIET[profile.diet] ?? words(profile.diet)),
    h(
      "span",
      { class: "more" },
      [
        profile.allergens.length
          ? `no ${profile.allergens.map((/** @type {string} */ a) => a.replaceAll("_", " ")).join(", ")}`
          : "no allergies set",
        profile.budget ? `up to ${rupees(profile.budget)}` : null,
      ]
        .filter(Boolean)
        .join(", "),
    ),
  );
}

/** @param {() => unknown} signOut */
export function openSettings(signOut) {
  const address = defaultAddress();
  const el = dialog(
    "settings",
    h("nav", { "aria-label": "Home" }, brand({ onclick: () => el.close() })),
    h("h2", null, "Your profile"),
    h("p", { class: "hint" }, app.profile.email ?? "A test user without an email"),
    h(
      "form",
      {
        onsubmit: async (/** @type {any} */ e) => {
          e.preventDefault();
          const form = e.currentTarget;
          await during(form, async () => {
            const input = readProfile(form);
            const next = await api.updateProfile(input.profile);
            // Saved addresses are never edited, so a change is a new default address.
            const moved = input.address.line !== address?.line || input.address.city !== address?.city;
            if (moved) await api.addAddress(input.address);
            app.profile = moved ? await api.profile() : next;
            showLimits();
            await refresh();
            forgetShops();
            if (location.hash.startsWith("#/shops")) window.dispatchEvent(new HashChangeEvent("hashchange"));
            else void loadShops();
            el.close();
            toast("Saved. The new rules apply from now on.");
          });
        },
      },
      profileFields(app.profile),
      h("p", { class: "error", role: "alert" }),
      h(
        "div",
        { class: "actions" },
        h("button", { type: "button", onclick: () => el.close() }, "Close"),
        h("button", { class: "primary" }, "Save"),
      ),
    ),
    h(
      "footer",
      null,
      app.options.genie &&
        h(
          "button",
          {
            class: "bare",
            "data-act": true,
            disabled: app.busy,
            onclick: async (/** @type {any} */ e) => (await newChat(e), el.close()),
          },
          "Start a new chat",
        ),
      h("button", { class: "bare", onclick: () => (el.close(), void signOut()) }, "Log out"),
    ),
  );
}
