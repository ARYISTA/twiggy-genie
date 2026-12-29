// What visitors see before they sign in: the food street, how it works, and the forms.
import { cloud, courier, food, genie, shop, street } from "./art.js";
import { brand, soundButton } from "./header.js";
import { hop, mascot } from "./mascot.js";
import { profileFields, readProfile } from "./profile.js";
import { sound } from "./sound.js";
import { alive, icon, isStill, move, pixels, reveal, scene } from "./stage.js";
import { api, app, CHAT, draft, store, TOKEN } from "./state.js";
import { during, fill, h, plural, toast } from "./ui.js";
import { canListen } from "./voice.js";

const SOURCE = "https://github.com/ARYISTA/twiggy-genie";
const GUIDE = `${SOURCE}/blob/main/docs/MCP.md`;
/** Opens beside this page, and the other page cannot reach back. */
const OUTSIDE = { target: "_blank", rel: "noopener noreferrer" };

/** What a visitor can do. For a signed-in user, what waits for them. */
function start(/** @type {() => unknown} */ signOut) {
  if (!app.profile)
    return [
      h(
        "div",
        { class: "start" },
        h("a", { class: "button primary", href: "#/try" }, "Try it without signing in"),
        h("a", { class: "button", href: "#/login" }, "Log in"),
        h("a", { class: "button", href: "#/signup" }, "Sign up"),
      ),
      h("p", { class: "free" }, h("strong", null, "Try it for free."), " No email needed."),
    ];
  const dishes = app.cart?.items.length ?? 0;
  return [
    h(
      "div",
      { class: "start" },
      h("a", { class: "button primary", href: "#/genie" }, "Open app"),
      h("a", { class: "button", href: "#/shops" }, "See restaurants"),
      h("button", { type: "button", onclick: signOut }, "Log out"),
    ),
    h(
      "p",
      { class: "free" },
      dishes ? `You have ${plural(dishes, "dish", "dishes")} in your cart.` : "You are logged in.",
    ),
  ];
}

/** The MCP server's tools, in the order in which an assistant normally needs them. */
const TOOLS = /** @type {const} */ ([
  ["search_restaurants", "Finds places and dishes that fit your rules"],
  ["get_menu", "Reads one menu, and says what you cannot have"],
  ["add_to_cart", "Adds, changes or swaps a dish"],
  ["view_cart", "Shows the dishes, the total and any problem"],
  ["preview_order", "Shows the exact order before you say yes"],
  ["place_order", "Orders what was previewed, and nothing else"],
  ["track_order", "Follows the order to your door"],
  ["cancel_order", "Cancels while the restaurant still can"],
  ["get_account", "Shows your addresses, limits and past orders"],
]);

/** Text to take away, with a button that copies it. @param {string} name @param {string} text */
function copyable(name, text) {
  const code = h("code", { tabindex: 0 }, text);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied.");
    } catch {
      // The browser said no. The text is marked, so that the user can copy it by hand.
      getSelection()?.selectAllChildren(code);
      toast("Your browser did not allow that. The text is selected, so you can copy it yourself.");
    }
  };
  return h(
    "div",
    { class: "copyable" },
    h("h4", null, name),
    h("pre", null, code),
    h("button", { type: "button", onclick: copy }, "Copy", h("span", { class: "unseen" }, ` this: ${name}`)),
  );
}

/** For people who bring their own assistant. The addresses are those of the server that sent this page. */
function assistants() {
  const { origin } = location;
  return h(
    "section",
    { class: "mcp", id: "mcp", "aria-labelledby": "mcp-title" },
    h(
      "div",
      { class: "kitchens" },
      h(
        "div",
        null,
        h("p", { class: "tag" }, "Remote MCP server"),
        h("h2", { id: "mcp-title", tabindex: -1 }, "Order food from any AI assistant."),
        h(
          "p",
          null,
          "Twiggy Genie gives your assistant nine food-ordering tools through a remote MCP server. Connect any MCP client that supports Streamable HTTP and can send a bearer token.",
        ),
      ),
      h(
        "div",
        { class: "row", "aria-hidden": "true" },
        pixels(shop("Biryani", "a"), 2),
        pixels(shop("Seafood", "b"), 2),
      ),
    ),
    h(
      "ul",
      { class: "tools-list", "aria-label": "The nine tools" },
      TOOLS.map(([name, what]) => h("li", null, h("code", null, name), h("span", null, what))),
    ),
    h(
      "div",
      { class: "hookup" },
      h(
        "div",
        null,
        h("h3", null, "From token to dinner"),
        h(
          "ol",
          { class: "journey" },
          h(
            "li",
            null,
            h("b", null, "Get a token."),
            " Ask for a test token, or use the one that the API returns when you sign up or log in.",
          ),
          h("li", null, h("b", null, "Connect your MCP client"), " to the endpoint, with that token."),
          h("li", null, h("b", null, "Discover the tools."), " Your client lists all nine by itself."),
          h("li", null, h("b", null, "Search menus and fill a cart,"), " in your own words."),
          h(
            "li",
            null,
            h("b", null, "Preview, then confirm."),
            " No order is placed without a preview. Above ₹2,000 it takes a second confirmation.",
          ),
        ),
      ),
      h(
        "div",
        null,
        copyable("Endpoint", `${origin}/mcp`),
        copyable(
          "Get a test token",
          `curl -s ${origin}/api/eval/token \\\n  -d '{ "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500 }'`,
        ),
        copyable(
          "Connect Claude Code",
          `claude mcp add --transport http twiggy ${origin}/mcp \\\n  --header "Authorization: Bearer YOUR_TOKEN"`,
        ),
        h("a", { class: "button", href: GUIDE, ...OUTSIDE }, "Read the MCP setup guide"),
      ),
    ),
    h(
      "div",
      { class: "enforced" },
      icon("check", 2),
      h(
        "p",
        null,
        h("strong", null, "The rules are code, not a prompt."),
        " Diet, allergens, budget and order confirmation are checked by code on the server. An assistant that forgets them, or is talked out of them, is refused.",
      ),
    ),
  );
}

/** The home page. Logged-in users see it as well. @param {Element} root @param {boolean} arrived from another page @param {() => unknown} signOut */
export function showLanding(root, arrived, signOut) {
  const speaks = app.options.genie && canListen();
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
          h(
            "button",
            {
              type: "button",
              onclick: () => {
                const title = /** @type {HTMLElement} */ (document.getElementById("mcp-title"));
                document
                  .getElementById("mcp")
                  ?.scrollIntoView({ behavior: isStill() ? "auto" : "smooth", block: "start" });
                title.focus({ preventScroll: true });
              },
            },
            "MCP server",
          ),
          soundButton(),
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
          start(signOut),
        ),
        h("div", { class: "star" }, mascot("idle", 3, { friendly: true }), pixels(cloud(), 4)),
      ),
      h(
        "div",
        { class: "passing", "aria-hidden": "true" },
        alive((f) => courier({ frame: f }), 3),
      ),
    ),
    assistants(),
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
      "footer",
      { class: "foot" },
      h(
        "p",
        null,
        "A competition demo. Restaurants, orders and deliveries are simulated, and nothing is charged.",
      ),
      h("a", { class: "button", href: SOURCE, ...OUTSIDE }, "Source code on GitHub"),
    ),
  );
  fill(root, page);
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

/** @param {Element} root @param {Tab} tab @param {() => Promise<void>} enter opens the app for the new session */
export function showForm(root, tab, enter) {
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
