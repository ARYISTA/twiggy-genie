// What visitors see before they sign in: the food street, how it works, and the forms.
import { cloud, courier, food, genie, shop, street } from "./art.js";
import { enter, go } from "./app.js";
import { send } from "./chat.js";
import { brand, soundButton } from "./header.js";
import { hop, mascot } from "./mascot.js";
import { profileFields, readProfile } from "./profile.js";
import { sound } from "./sound.js";
import { alive, icon, move, pixels, reveal, scene } from "./stage.js";
import { api, app, CHAT, draft, keepDraft, store, TOKEN } from "./state.js";
import { $, during, fill, h, plural } from "./ui.js";
import { edited, microphone, render, showTongue, tongues, voicePanel } from "./voice.js";

/** The words under the question. For a signed-in user, what waits for them. */
function aside() {
  if (!app.profile)
    return ["No account needed to try it. ", h("a", { href: "#/signup" }, "Or create one"), "."];
  const dishes = app.cart?.items.length ?? 0;
  return [
    dishes ? `You have ${plural(dishes, "dish", "dishes")} in your cart. ` : "You are logged in. ",
    h("a", { href: "#/shops" }, "See restaurants"),
    ".",
  ];
}
/** @param {string} text */
function askGenie(text) {
  if (!app.profile) {
    keepDraft(text);
    return go("try");
  }
  go("genie");
  if (!text.trim()) return $("text").focus();
  if (!app.busy && app.options.genie) return void send(text);
  // Genie is still busy with the last message.
  keepDraft(text);
  $("text").value = text;
}

/** The home page. Logged-in users see it as well. @param {Element} root @param {boolean} arrived from another page */
export function showLanding(root, arrived) {
  const speaks = app.options.genie && microphone("home-mic");
  const ask = h("input", {
    id: "home-text",
    oninput: edited,
    "aria-label": "What do you feel like eating?",
    placeholder: "Dosa under ₹300, no peanuts",
    maxlength: 1000,
    value: app.profile ? "" : draft(),
  });
  const page = h(
    "div",
    { class: "landing" },
    h(
      "section",
      { class: "hero" },
      scene("sky", street, (w) => (w > 2200 ? 4 : w > 700 ? 3 : 2)),
      h(
        "div",
        { class: "clouds", "aria-hidden": "true" },
        pixels(cloud(), 3),
        pixels(cloud(), 2),
        pixels(cloud(), 3),
      ),
      h(
        "header",
        { class: "top" },
        brand(),
        h(
          "nav",
          null,
          soundButton(),
          app.profile
            ? h("a", { class: "button", href: "#/genie" }, "Open app")
            : h("a", { class: "button", href: "#/login" }, "Log in"),
        ),
      ),
      h(
        "div",
        { class: "pitch" },
        h(
          "div",
          { class: "words" },
          h(
            "h1",
            { tabindex: -1 },
            h("span", null, "Say it. "),
            h("span", null, "Genie finds it. "),
            h("span", null, "You say yes."),
          ),
          h(
            "p",
            null,
            "Order food by chatting with a genie who never forgets your diet, your allergies or your budget.",
          ),
          h(
            "form",
            {
              class: "ask",
              onsubmit: (/** @type {any} */ e) => {
                e.preventDefault();
                askGenie(ask.value);
              },
            },
            speaks,
            ask,
            h("button", { class: "primary" }, "Ask Genie"),
          ),
          speaks && voicePanel("home-voice"),
          h("div", { class: "under" }, speaks && tongues(), h("p", { class: "aside" }, aside())),
        ),
        h("div", { class: "star" }, mascot("idle", 3, { friendly: true }), pixels(cloud(), 4)),
      ),
      h(
        "div",
        { class: "passing", "aria-hidden": "true" },
        alive((f) => courier({ frame: f }), 3),
      ),
    ),
    h(
      "section",
      { class: "strip" },
      h("h2", null, "From craving to doorstep"),
      h(
        "ol",
        null,
        h(
          "li",
          { class: "one" },
          h(
            "div",
            { class: "panel" },
            h("p", { class: "say" }, "Something spicy under ₹300. No peanuts."),
            pixels(genie("think"), 2),
          ),
          h("h3", null, "Tell Genie"),
          h(
            "p",
            null,
            speaks
              ? "Type it or say it, in English or Hinglish. Change your mind as often as you like."
              : "Type it the way you would say it. Change your mind as often as you like.",
          ),
        ),
        h(
          "li",
          { class: "two" },
          h(
            "div",
            { class: "panel" },
            h(
              "ul",
              { class: "sorting" },
              h("li", null, pixels(food("dosa"), 2), h("span", null, icon("check"), "Fits")),
              h("li", { class: "out" }, pixels(food("chikki"), 2), h("span", null, "Peanut")),
              h("li", null, pixels(food("curry"), 2), h("span", null, icon("check"), "Fits")),
            ),
          ),
          h("h3", null, "Your rules hold"),
          h(
            "p",
            null,
            "The server checks every dish against your profile. Genie cannot talk its way around it.",
          ),
        ),
        h(
          "li",
          { class: "three" },
          h("div", { class: "panel" }, h("p", { class: "say mine" }, "Yes"), pixels(courier(), 3)),
          h("h3", null, "You say yes"),
          h(
            "p",
            null,
            "See the exact order and price first. Above ₹2,000 you confirm twice. Then follow it home.",
          ),
        ),
      ),
    ),
    h(
      "section",
      { class: "kitchens" },
      h(
        "div",
        null,
        h("h2", null, "Already have an assistant?"),
        h(
          "p",
          null,
          "Claude and other assistants can order from the same kitchens over MCP, with the same rules. Point yours at:",
        ),
        h("code", null, `${location.origin}/mcp`),
      ),
      h(
        "div",
        { class: "row", "aria-hidden": "true" },
        pixels(shop("Biryani", "a"), 2),
        pixels(shop("Seafood", "b"), 2),
      ),
    ),
    h(
      "footer",
      { class: "foot" },
      h(
        "p",
        null,
        "A competition demo. Restaurants, orders and deliveries are simulated, and nothing is charged.",
      ),
      app.profile
        ? h("a", { class: "button", href: "#/genie" }, "Open app")
        : h("a", { class: "button", href: "#/try" }, "Try it now"),
    ),
  );
  fill(root, page);
  showTongue();
  render();
  // One entrance: the words, then Genie rises.
  reveal(page.querySelector(".words"), 0.05);
  move(
    page.querySelector(".star"),
    {
      opacity: [0, 1],
      transform: ["translateY(70px) scale(0.8)", "translateY(-10px) scale(1.03)", "translateY(0) scale(1)"],
    },
    { duration: 0.75, delay: 0.2 },
  );
  if (!arrived) return;
  hop(page.querySelector(".logo .pixels"));
  page.querySelector("h1")?.focus({ preventScroll: true });
}

const TABS = /** @type {const} */ ([
  ["try", "Try it"],
  ["signup", "Sign up"],
  ["login", "Log in"],
]);
/** @typedef {(typeof TABS)[number][0]} Tab */

/** @param {Element} root @param {Tab} tab */
export function showForm(root, tab) {
  const email = () =>
    h(
      "label",
      null,
      "Email",
      h("input", { name: "email", type: "email", required: true, autocomplete: "email" }),
    );
  const password = (/** @type {boolean} */ fresh) =>
    h(
      "label",
      null,
      "Password",
      h("input", {
        name: "password",
        type: "password",
        required: true,
        minlength: fresh ? 10 : 1,
        autocomplete: fresh ? "new-password" : "current-password",
      }),
      fresh && h("small", { class: "hint" }, "10 or more characters"),
    );
  const [title, lead, action, fields] = /** @type {Record<Tab, [string, string, string, () => any[]]>} */ ({
    try: [
      "Try it now",
      "You get a new test user. Nothing you order is real.",
      "Start eating",
      () => profileFields(),
    ],
    signup: [
      "Create your account",
      "Genie keeps to these rules in every order. You can change them later.",
      "Create account",
      () => [h("div", { class: "pair" }, email(), password(true)), profileFields()],
    ],
    login: [
      "Welcome back",
      "Your cart and orders are where you left them.",
      "Log in",
      () => [email(), password(false)],
    ],
  })[tab];
  const submit = async (/** @type {any} */ e) => {
    e.preventDefault();
    const form = e.currentTarget;
    await during(form, async () => {
      const get = (/** @type {string} */ n) => String(new FormData(form).get(n) ?? "");
      if (tab === "login") store.setItem(TOKEN, await api.logIn(get("email"), get("password")));
      else {
        const input = readProfile(form);
        if (tab === "signup") {
          store.setItem(
            TOKEN,
            await api.signUp({
              email: get("email"),
              password: get("password"),
              ...input.profile,
              address: input.address,
            }),
          );
        } else {
          store.setItem(TOKEN, await api.tryOut(input.profile));
          await api.addAddress(input.address);
        }
      }
      store.removeItem(CHAT);
      await enter();
      sound.play(tab === "login" ? "login_success" : "signup_success");
    });
  };
  const card = h(
    "main",
    { class: "desk" },
    h("div", { class: "title" }, h("h1", { class: "display", tabindex: -1 }, title), soundButton()),
    h("p", null, lead),
    h(
      "nav",
      { class: "tabs", "aria-label": "Ways to start" },
      TABS.map(([id, name]) => h("a", { href: `#/${id}`, "aria-current": id === tab && "page" }, name)),
    ),
    draft() && h("p", { class: "note" }, `Genie is holding your message: “${draft()}”`),
    h(
      "form",
      { onsubmit: submit },
      fields(),
      h("p", { class: "error", role: "alert" }),
      h("button", { class: "primary wide" }, action),
    ),
  );
  fill(
    root,
    h(
      "div",
      { class: "arrive" },
      h(
        "div",
        { class: "view" },
        scene("sky", street, (w) => (w > 700 ? 4 : w > 420 ? 3 : 2)),
        brand(),
        h("div", { class: "host" }, mascot("idle", 3, { friendly: true })),
      ),
      card,
    ),
  );
  reveal(card);
  if (app.session > 1) card.querySelector("h1")?.focus({ preventScroll: true });
}
