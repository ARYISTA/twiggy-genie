import { ApiError, createClient } from "./api.js";
import { waitUntilReady } from "./connect.js";

/** @typedef {ReturnType<typeof createClient>} Client */

const TOKEN = "twiggy.token";
const CHAT = "twiggy.chat";
/** Text that was typed but not sent. */
const DRAFT = "twiggy.draft";
// Only for this tab, so a shared computer does not stay signed in.
const store = window.sessionStorage;
const root = /** @type {HTMLElement} */ (document.getElementById("app"));

/** After this long without an answer, the server or its database may have gone to sleep. */
const MAY_SLEEP_AFTER_MS = 4 * 60_000;
let lastAnswer = 0;

const api = createClient({
  token: store.getItem(TOKEN),
  fetch: async (path, init) => {
    const response = await fetch(path, init);
    lastAnswer = Date.now();
    return response;
  },
  onSignedOut: () => {
    const draft = store.getItem(DRAFT);
    store.clear();
    keepDraft(draft ?? "");
    showWelcome();
    toast("Please sign in again.");
  },
});

/** @type {any} */
let options = null;
/** @type {any} */
let profile = null;
/** @type {any} */
let cart = null;
/** @type {any[]} */
let orders = [];
let busy = false;
/** Changes with every sign-in and sign-out, so that late answers for an earlier user are dropped. */
let session = 0;

/** Keeps unsent text through waiting, signing in and a reload. */
function keepDraft(/** @type {string} */ text) {
  if (text.trim()) store.setItem(DRAFT, text);
  else store.removeItem(DRAFT);
}

// ---------- Building the page. Text is always set as text, never as HTML. ----------

/**
 * @param {string} tag
 * @param {Record<string, any> | null} [props]
 * @param {...any} children
 * @returns {any}
 */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else if (key === "value" || key === "checked" || key === "disabled") /** @type {any} */ (el)[key] = value;
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  fill(el, children);
  return el;
}
/** Replaces what an element holds. Lists may be nested, and empty values are left out. @param {Element} el @param {...any} children */
function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
}
const $ = (/** @type {string} */ id) => /** @type {any} */ (document.getElementById(id));
const rupees = (/** @type {number} */ n) => `₹${n.toLocaleString("en-IN")}`;
const words = (/** @type {string} */ s) => {
  const text = s.replaceAll("_", " ").toLowerCase();
  return text[0]?.toUpperCase() + text.slice(1);
};
const DIET = /** @type {Record<string, string>} */ ({
  veg: "Vegetarian",
  jain: "Jain",
  eggetarian: "Eggetarian",
  nonveg: "Non-vegetarian",
});
const time = (/** @type {string} */ iso) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

let toastTimer = 0;
function toast(/** @type {string} */ message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("shown");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("shown"), 5000);
}
const messageOf = (/** @type {unknown} */ e) => {
  if (!(e instanceof ApiError)) {
    console.error(e);
    return "Something went wrong. Try again.";
  }
  const issue = /** @type {any} */ (e.details)?.issues?.[0];
  return issue ? `${words(issue.field || "Form")}: ${issue.message}` : e.message;
};

/** `**bold**` inside a line. @param {string} text */
const inline = (text) =>
  text
    .split(/\*\*(.+?)\*\*/g)
    .map((part, i) => (i % 2 ? h("strong", null, part) : part.replace(/\*(\S[^*]*)\*/g, "$1")));

/** The small part of Markdown that Genie uses: paragraphs, lists, tables and bold. @param {string} text */
function rich(text) {
  /** @type {any[]} */
  const out = [];
  /** @type {any} */
  let block = null;
  for (const line of text.split("\n")) {
    const item = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(line);
    const row = /^\s*\|(.+)\|\s*$/.exec(line);
    if (item) {
      const tag = item[1] ? "OL" : "UL";
      if (block?.tagName !== tag)
        out.push((block = h(tag.toLowerCase(), item[1] ? { start: item[1] } : null)));
      block.append(h("li", null, inline(item[2] ?? "")));
    } else if (row) {
      const cells = (row[1] ?? "").split("|").map((c) => c.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      const head = block?.tagName !== "TABLE";
      if (head) out.push(h("div", { class: "scroll" }, (block = h("table"))));
      block.append(
        h(
          "tr",
          null,
          cells.map((c) => h(head ? "th" : "td", null, inline(c))),
        ),
      );
    } else if (!line.trim()) block = null;
    else {
      const plain = line.replace(/^#+\s*/, "");
      if (block?.tagName !== "P") out.push((block = h("p", null, inline(plain))));
      else block.append(h("br"), ...inline(plain));
    }
  }
  return out;
}

/** Runs work for one button or form and shows what went wrong. @param {any} el @param {() => Promise<void>} work */
async function during(el, work) {
  const controls = el.tagName === "FORM" ? [...el.querySelectorAll("button")] : [el];
  if (controls.some((c) => c.disabled)) return;
  controls.forEach((c) => (c.disabled = true));
  const error = el.querySelector?.(".error");
  if (error) error.textContent = "";
  try {
    await work();
  } catch (e) {
    if (error) error.textContent = messageOf(e);
    else toast(messageOf(e));
  } finally {
    controls.forEach((c) => (c.disabled = false));
  }
}

// ---------- Profile form, for sign-up, a trial and the settings ----------

/** @param {any} [current] */
function profileFields(current) {
  const address = current?.addresses.find((/** @type {any} */ a) => a.is_default);
  const other = (current?.allergens ?? []).filter(
    (/** @type {string} */ a) => !options.allergens.includes(a),
  );
  const city = address?.city ?? current?.city;
  return [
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
        "Diet",
        h(
          "select",
          { name: "diet" },
          options.diets.map((/** @type {string} */ d) =>
            h("option", { value: d, selected: d === current?.diet }, DIET[d] ?? d),
          ),
        ),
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
    ),
    h("p", { class: "hint" }, "Delivery times are simulated and measured from the centre of your city."),
    h(
      "fieldset",
      null,
      h("legend", null, "Allergies"),
      h(
        "div",
        { class: "checks" },
        options.allergens.map((/** @type {string} */ a) =>
          h(
            "label",
            { class: "check" },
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
        "label",
        null,
        "Other allergies, separated by commas",
        h("input", { name: "other", maxlength: 200, value: other.join(", ") }),
      ),
      h(
        "p",
        { class: "hint" },
        "Restaurants do not report other allergens. With one of those, no dish can be verified or ordered.",
      ),
    ),
    h(
      "label",
      null,
      "Budget for one order in ₹ (optional)",
      h("input", {
        name: "budget",
        type: "number",
        min: 1,
        max: 1000000,
        step: 1,
        inputmode: "numeric",
        value: current?.budget ?? "",
      }),
    ),
  ];
}
/** @param {HTMLFormElement} form */
function readProfile(form) {
  const data = new FormData(form);
  const text = (/** @type {string} */ name) => String(data.get(name) ?? "").trim();
  const other = text("other")
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  const { name: city, lat, lng } = options.cities.find((/** @type {any} */ c) => c.name === text("city"));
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

// ---------- Welcome ----------

/** @param {"signup" | "login" | "trial"} [tab] */
function showWelcome(tab = "signup") {
  session++;
  profile = cart = null;
  orders = [];
  busy = false;
  const errorLine = h("p", { class: "error", role: "alert" });
  const email = h(
    "label",
    null,
    "Email",
    h("input", { name: "email", type: "email", required: true, autocomplete: "email" }),
  );
  const password = (/** @type {boolean} */ fresh) =>
    h(
      "label",
      null,
      fresh ? "Password (10 or more characters)" : "Password",
      h("input", {
        name: "password",
        type: "password",
        required: true,
        minlength: fresh ? 10 : 1,
        autocomplete: fresh ? "new-password" : "current-password",
      }),
    );
  const forms = {
    signup: () => [
      email,
      password(true),
      profileFields(),
      errorLine,
      h("button", { class: "primary" }, "Create account"),
    ],
    login: () => [email, password(false), errorLine, h("button", { class: "primary" }, "Log in")],
    trial: () => [
      h("p", null, "Look around with a new test user. Nothing you order is real."),
      profileFields(),
      errorLine,
      h("button", { class: "primary" }, "Start"),
    ],
  };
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
      await showMain();
    });
  };
  const tabs = /** @type {const} */ ([
    ["signup", "Sign up"],
    ["login", "Log in"],
    ["trial", "Try it"],
  ]);
  fill(
    root,
    h(
      "main",
      { class: "welcome" },
      h(
        "section",
        { class: "intro" },
        h("img", { src: "/icon.svg", alt: "", width: 56, height: 56 }),
        h("h1", null, "Twiggy Genie"),
        h(
          "p",
          { class: "lead" },
          "Say what you feel like eating. Genie finds it, keeps to your diet, allergies and budget, and orders only after your yes.",
        ),
        h("p", { class: "hint" }, "A competition demo. Restaurants, orders and deliveries are simulated."),
      ),
      h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "tabs" },
          tabs.map(([id, name]) =>
            h(
              "button",
              { type: "button", "aria-pressed": String(id === tab), onclick: () => showWelcome(id) },
              name,
            ),
          ),
        ),
        store.getItem(DRAFT) &&
          h("p", { class: "kept" }, `Your message is waiting in the chat: “${store.getItem(DRAFT)}”`),
        h("form", { onsubmit: submit }, forms[tab]()),
      ),
    ),
  );
}

// ---------- Main screen ----------

async function showMain() {
  const mine = ++session;
  const [p, c, o] = await Promise.all([api.profile(), api.cart(), api.orders()]);
  if (mine !== session) return;
  profile = p;
  fill(
    root,
    h(
      "div",
      { class: "shell", "data-view": "chat", id: "shell" },
      h(
        "header",
        null,
        h("img", { src: "/icon.svg", alt: "", width: 32, height: 32 }),
        h("h1", null, "Twiggy Genie"),
        h("button", { class: "limits", id: "limits", onclick: openSettings, title: "Change your profile" }),
        h("button", { class: "quiet", onclick: signOut }, "Log out"),
      ),
      h(
        "nav",
        { "aria-label": "Views" },
        [
          ["chat", "Chat"],
          ["cart", "Cart"],
          ["orders", "Orders"],
        ].map(([id, name]) =>
          h(
            "button",
            {
              id: `nav-${id}`,
              "aria-pressed": String(id === "chat"),
              onclick: () => view(/** @type {string} */ (id)),
            },
            name,
          ),
        ),
      ),
      h(
        "main",
        { class: "chat" },
        h("div", { id: "log", role: "log", "aria-live": "polite", "aria-label": "Conversation" }),
        h(
          "form",
          {
            id: "composer",
            onsubmit: (/** @type {any} */ e) => (e.preventDefault(), void send($("text").value)),
          },
          h("textarea", {
            id: "text",
            rows: 1,
            maxlength: 1000,
            "aria-label": "Message to Genie",
            placeholder: "What would you like to eat?",
            value: store.getItem(DRAFT),
            oninput: (/** @type {any} */ e) => keepDraft(e.currentTarget.value),
            onkeydown: (/** @type {KeyboardEvent} */ e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.isComposing)
                (e.preventDefault(), $("composer").requestSubmit());
            },
          }),
          h("button", { class: "primary", id: "send" }, "Send"),
        ),
      ),
      h(
        "aside",
        { class: "side" },
        h("section", { id: "cart", "aria-label": "Cart" }),
        h("section", { id: "orders", "aria-label": "Orders" }),
      ),
    ),
  );
  showLimits();
  showCart(c);
  showOrders(o);
  await openChat();
}
function view(/** @type {string} */ name) {
  $("shell").dataset.view = name;
  for (const id of ["chat", "cart", "orders"])
    $(`nav-${id}`).setAttribute("aria-pressed", String(id === name));
}
function showLimits() {
  fill(
    $("limits"),
    h("strong", null, `${DIET[profile.diet] ?? profile.diet} · ${profile.city}`),
    h(
      "span",
      null,
      [
        profile.allergens.length
          ? `No ${profile.allergens.map((/** @type {string} */ a) => a.replaceAll("_", " ")).join(", ")}`
          : "No allergies set",
        profile.budget ? `up to ${rupees(profile.budget)}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
  );
}
async function signOut() {
  await api.logOut();
  store.clear();
  showWelcome("login");
}

/** @param {any[]} children */
function dialog(...children) {
  const el = h("dialog", { class: "card", onclose: () => el.remove() }, children);
  document.body.append(el);
  el.showModal();
  return el;
}
function openSettings() {
  const address = profile.addresses.find((/** @type {any} */ a) => a.is_default);
  const el = dialog(
    h("h2", null, "Your profile"),
    profile.email && h("p", { class: "hint" }, profile.email),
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
            profile = moved ? await api.profile() : next;
            showLimits();
            showCart(await api.cart());
            el.close();
            toast("Saved. The new rules apply from now on.");
          });
        },
      },
      profileFields(profile),
      h("p", { class: "error", role: "alert" }),
      h(
        "div",
        { class: "actions" },
        h("button", { type: "button", class: "quiet", onclick: () => el.close() }, "Close"),
        h("button", { class: "primary" }, "Save"),
      ),
    ),
  );
}

// ---------- Cart ----------

function showCart(/** @type {any} */ next) {
  // Genie's question was about the cart as it was. The server would refuse a yes to it.
  if (cart && (cart.cart_id !== next.cart_id || cart.version !== next.version)) forgetChoices();
  cart = next;
  const el = $("cart");
  if (!el) return;
  const count = cart.items.reduce((/** @type {number} */ n, /** @type {any} */ i) => n + i.quantity, 0);
  $("nav-cart").textContent = count ? `Cart (${count})` : "Cart";
  if (!cart.items.length) {
    fill(el, h("h2", null, "Your cart"), h("p", { class: "hint" }, "Empty. Ask Genie for something."));
    return;
  }
  const change = (/** @type {any} */ item, /** @type {number} */ quantity) => (/** @type {any} */ e) =>
    during(e.currentTarget, async () => {
      const label = e.currentTarget.getAttribute("aria-label");
      try {
        showCart(await api.setQuantity(cart, item.dish_id, quantity));
        // The buttons are new, so the focus has to be put back for people who use the keyboard.
        el.querySelector(`button[aria-label="${CSS.escape(label)}"]`)?.focus();
      } catch (error) {
        await refresh();
        throw error;
      }
    });
  fill(
    el,
    h("h2", null, "Your cart"),
    h("p", { class: "from" }, cart.restaurant.name),
    h(
      "ul",
      { class: "lines" },
      cart.items.map((/** @type {any} */ i) =>
        h(
          "li",
          null,
          h("span", { class: "dish" }, i.name, h("small", null, `${rupees(i.unit_price)} each`)),
          h(
            "span",
            { class: "stepper" },
            h(
              "button",
              { disabled: busy, "aria-label": `One ${i.name} less`, onclick: change(i, i.quantity - 1) },
              "−",
            ),
            h("output", { "aria-label": "Quantity" }, String(i.quantity)),
            h(
              "button",
              { disabled: busy, "aria-label": `One ${i.name} more`, onclick: change(i, i.quantity + 1) },
              "+",
            ),
          ),
          h("span", { class: "money" }, rupees(i.line_total)),
        ),
      ),
    ),
    h("p", { class: "total" }, h("span", null, "Total"), h("strong", null, rupees(cart.total))),
    h(
      "p",
      { class: "hint" },
      [
        cart.eta && `About ${cart.eta.minutes} min (simulated)`,
        cart.budget && `Budget ${rupees(cart.budget)}`,
      ]
        .filter(Boolean)
        .join(" · "),
    ),
    cart.problems.map((/** @type {any} */ p) => h("p", { class: "problem" }, p.message)),
    h(
      "div",
      { class: "actions" },
      h(
        "button",
        {
          class: "quiet",
          disabled: busy,
          onclick: (/** @type {any} */ e) =>
            during(e.currentTarget, async () => showCart(await api.clearCart())),
        },
        "Clear cart",
      ),
      h(
        "button",
        {
          class: "primary",
          "data-blocked": cart.problems.length > 0,
          disabled: busy || cart.problems.length > 0,
          onclick: (/** @type {any} */ e) =>
            during(e.currentTarget, async () => reviewOrder(await api.preview())),
        },
        "Review order",
      ),
    ),
  );
}

/** Shows exactly what the server will order. Only the button in this dialog can place it. @param {any} preview @param {string} [again] */
function reviewOrder(preview, again) {
  const el = dialog(
    h("h2", null, again ? "Confirm once more" : "Review your order"),
    again && h("p", { class: "problem" }, again),
    h("p", { class: "from" }, preview.restaurant.name),
    h(
      "ul",
      { class: "lines" },
      preview.items.map((/** @type {any} */ i) =>
        h(
          "li",
          null,
          h("span", { class: "dish" }, `${i.quantity} × ${i.name}`),
          h("span", { class: "money" }, rupees(i.line_total)),
        ),
      ),
    ),
    h("p", { class: "total" }, h("span", null, "Total"), h("strong", null, rupees(preview.total))),
    h("p", null, `To ${preview.address.line}, ${preview.address.city}`),
    h(
      "p",
      { class: "hint" },
      `About ${preview.eta.minutes} min (simulated). This offer ends at ${time(preview.expires_at)}.`,
    ),
    profile.allergens.length > 0 &&
      h(
        "p",
        { class: "hint" },
        "Restaurants list their own allergens and report nothing about cross-contamination. If an allergy is serious, please ask the restaurant.",
      ),
    h("p", { class: "error", role: "alert" }),
    h(
      "div",
      { class: "actions" },
      h("button", { class: "quiet", onclick: () => el.close() }, "Not now"),
      h(
        "button",
        {
          class: "primary",
          onclick: async (/** @type {any} */ e) => {
            const button = e.currentTarget;
            const error = el.querySelector(".error");
            if (button.disabled) return;
            // This id is used once. After any failure the user starts again from the cart.
            button.disabled = true;
            try {
              const result = await api.placeOrder(preview.confirmation_id);
              el.close();
              if (result.result === "ADDITIONAL_CONFIRMATION_REQUIRED")
                reviewOrder(
                  result.preview,
                  "This is a large order. Nothing is ordered until you confirm it once more.",
                );
              else {
                toast(`Order placed with ${result.order.restaurant.name}.`);
                view("orders");
              }
            } catch (failure) {
              const unknown = failure instanceof ApiError && (failure.status === 0 || failure.status >= 500);
              error.textContent = unknown
                ? "It is not clear whether the order went through. Check your orders before you try again."
                : messageOf(failure);
            }
            await refresh();
          },
        },
        `Place order · ${rupees(preview.total)}`,
      ),
    ),
  );
}

// ---------- Orders ----------

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
const running = (/** @type {any} */ o) => !["DELIVERED", "CANCELLED"].includes(o.status);

function showOrders(/** @type {any[]} */ next) {
  const same = JSON.stringify(next) === JSON.stringify(orders);
  orders = next;
  const el = $("orders");
  // Drawing again would take the focus from a button.
  if (!el || (same && el.childElementCount)) return;
  const active = orders.filter(running).length;
  $("nav-orders").textContent = active ? `Orders (${active})` : "Orders";
  fill(
    el,
    h("h2", null, "Your orders"),
    orders.length
      ? orders.map((o) =>
          h(
            "article",
            { class: `order ${running(o) ? "" : "over"}` },
            h(
              "p",
              { class: "from" },
              o.restaurant.name,
              h("span", { class: `badge ${o.status}` }, words(o.status)),
            ),
            h("p", null, o.items.map((/** @type {any} */ i) => `${i.quantity} × ${i.name}`).join(", ")),
            running(o) &&
              h(
                "ol",
                { class: "steps", "aria-hidden": "true" },
                STEPS.map((s) =>
                  h("li", { class: STEPS.indexOf(s) <= STEPS.indexOf(o.status) ? "done" : "" }),
                ),
              ),
            h(
              "p",
              { class: "hint" },
              `${rupees(o.total)} · placed ${time(o.placed_at)}${running(o) ? ` · expected ${time(o.estimated_delivery_at)}` : ""}`,
            ),
            o.can_cancel &&
              h("button", { class: "quiet", disabled: busy, onclick: () => askToCancel(o) }, "Cancel order"),
          ),
        )
      : h("p", { class: "hint" }, "No orders yet."),
  );
}
function askToCancel(/** @type {any} */ order) {
  const el = dialog(
    h("h2", null, "Cancel this order?"),
    h("p", null, `${order.restaurant.name}, ${rupees(order.total)}`),
    h(
      "div",
      { class: "actions" },
      h("button", { class: "quiet", onclick: () => el.close() }, "Keep it"),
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

async function refresh() {
  const mine = session;
  if (!profile) return;
  try {
    const [c, o] = await Promise.all([api.cart(), api.orders()]);
    if (mine !== session) return;
    showCart(c);
    showOrders(o);
  } catch (e) {
    if (mine === session) toast(messageOf(e));
  }
}
window.setInterval(() => {
  if (!profile || busy || document.hidden || !orders.some(running)) return;
  const mine = session;
  api
    .orders()
    .then((next) => mine === session && showOrders(next))
    .catch(() => {});
}, 5000);

// ---------- Chat ----------

const DOING = /** @type {Record<string, [string, string]>} */ ({
  search_restaurants: ["Searching restaurants", "Searched restaurants"],
  get_menu: ["Reading a menu", "Read a menu"],
  add_to_cart: ["Changing your cart", "Changed your cart"],
  view_cart: ["Checking your cart", "Checked your cart"],
  clear_cart: ["Clearing your cart", "Cleared your cart"],
  preview_order: ["Preparing a preview", "Prepared a preview"],
  place_order: ["Placing your order", "Sent your confirmation"],
  track_order: ["Checking your order", "Checked your order"],
  cancel_order: ["Cancelling your order", "Cancelled your order"],
});
/** What a step was about, such as the search words. @param {any} args @param {any} [result] */
const about = (args, result) => {
  const dish = result?.items?.find((/** @type {any} */ i) => i.dish_id === args?.dish_id);
  const text = args?.query ?? (args?.restaurant_id && result?.restaurant?.name) ?? dish?.name;
  return typeof text === "string" ? `: ${text}` : "";
};
/** @param {string} tool @param {any} args @param {any} [result] */
function step(tool, args, result) {
  const [now, after] = DOING[tool] ?? [words(tool), words(tool)];
  const state = !result ? "running" : result.ok ? "ok" : "refused";
  const why = result && !result.ok ? result.result?.error?.message : null;
  return h(
    "li",
    { class: state },
    h(
      "span",
      null,
      `${state === "ok" ? after : now}${about(args, result?.result)}`,
      state === "refused" && " – not done",
    ),
    result && h("small", null, `${Math.round(result.ms)} ms`),
    why && h("small", { class: "why" }, why),
  );
}
const scrollDown = () => ($("log").scrollTop = $("log").scrollHeight);

/** @param {string} text */
function userBubble(text) {
  $("log").append(h("div", { class: "bubble user" }, text));
}
/** One answer: the tool steps first, then the text and, if Genie waits for a yes, the buttons. */
function answerBubble() {
  const steps = h("ul", { class: "tools", "aria-label": "What Genie did" });
  const text = h("div", { class: "text" });
  const el = h("div", { class: "bubble genie" }, steps, text);
  $("log").append(el);
  return { el, steps, text };
}
function forgetChoices() {
  document.querySelectorAll(".choices").forEach((el) => el.remove());
  document.querySelectorAll(".waiting").forEach((el) => el.classList.remove("waiting"));
}

/** @param {any} el @param {"order" | "replace" | null} waiting */
function askForYes(el, waiting) {
  if (!waiting) return;
  const [yes, no, noText] =
    waiting === "order"
      ? ["Yes, place this order", "Not now", "No, don't order it."]
      : ["Yes, replace my cart", "Keep my cart", "No, keep my cart as it is."];
  el.classList.add("waiting");
  // The same words as typed by hand. The server alone decides what they confirm.
  el.append(
    h(
      "div",
      { class: "choices" },
      h("button", { class: "primary", onclick: () => send("yes") }, yes),
      h("button", { class: "quiet", onclick: () => send(noText) }, no),
    ),
  );
}

function greet() {
  const ideas = ["Something spicy under ₹300", "A light lunch in 30 minutes", "Dessert under ₹150"];
  fill(
    $("log"),
    h(
      "div",
      { class: "bubble genie" },
      h(
        "p",
        null,
        options.genie
          ? "Hi! What would you like to eat? I always keep to your profile, and I order only after your yes."
          : "Chat is switched off on this server, because no language model is set up.",
      ),
      options.genie &&
        h(
          "div",
          { class: "ideas" },
          ideas.map((idea) => h("button", { onclick: () => send(idea) }, idea)),
        ),
    ),
  );
}

async function openChat() {
  const mine = session;
  greet();
  setBusy(false);
  const id = store.getItem(CHAT);
  if (!id || !options.genie) return;
  try {
    const chat = await api.chat(id);
    if (mine !== session) return;
    chat.turns.forEach((/** @type {any} */ turn, /** @type {number} */ i) => {
      userBubble(turn.user);
      const { el, steps, text } = answerBubble();
      steps.append(...turn.trace.map((/** @type {any} */ t) => step(t.tool, t.arguments, t)));
      text.append(...rich(turn.reply));
      if (i === chat.turns.length - 1)
        askForYes(
          el,
          chat.awaiting_confirmation ? "order" : chat.awaiting_cart_replacement ? "replace" : null,
        );
    });
    scrollDown();
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) store.removeItem(CHAT);
    else if (mine === session) toast(messageOf(e));
  }
}
function setBusy(/** @type {boolean} */ on) {
  busy = on;
  $("send").disabled = on || !options.genie;
  $("text").disabled = !options.genie;
  /** @type {NodeListOf<HTMLButtonElement>} */
  const buttons = document.querySelectorAll(".choices button, .ideas button, #cart button, #orders button");
  for (const button of buttons) button.disabled = on || "blocked" in button.dataset;
}

async function send(/** @type {string} */ raw) {
  const message = raw.trim();
  if (!message || busy || !options.genie) return;
  const mine = session;
  view("chat");
  forgetChoices();
  setBusy(true);
  const box = $("text");
  if (box.value.trim() === message) {
    box.value = "";
    keepDraft("");
  }
  userBubble(message);
  const { el, steps, text } = answerBubble();
  text.append(h("p", { class: "thinking" }, "Genie is thinking…"));
  scrollDown();
  /** @type {any} */
  let open = null;
  /** @type {"order" | "replace" | null} */
  let waiting = null;
  let streamed = "";
  let sent = false;
  let reached = true;
  try {
    // Asked before sending, because a message is sent only once.
    if (Date.now() - lastAnswer > MAY_SLEEP_AFTER_MS) {
      reached = await waitUntilReady({
        onState: (state) => fill(text, h("p", { class: "thinking" }, `${CONNECTION[state][0]}…`)),
      });
      if (mine !== session) return;
      if (!reached) throw new ApiError(503, "NOT_READY", "Twiggy did not answer. Your message was not sent.");
      fill(text, h("p", { class: "thinking" }, "Genie is thinking…"));
    }
    let id = store.getItem(CHAT);
    if (!id) store.setItem(CHAT, (id = await api.startChat()));
    for await (const event of api.say(/** @type {string} */ (id), message)) {
      if (mine !== session) return;
      sent = true;
      if (event.type === "tool_call") {
        open = { el: step(event.tool, event.arguments), args: event.arguments, tool: event.tool };
        steps.append(open.el);
      } else if (event.type === "tool_result") {
        const done = step(event.tool, open?.tool === event.tool ? open.args : null, event);
        // A call that Genie's own rules refused has no start event.
        if (open?.tool === event.tool) open.el.replaceWith(done);
        else steps.append(done);
        open = null;
        if (event.ok && ["add_to_cart", "clear_cart"].includes(event.tool))
          void api
            .cart()
            .then((c) => mine === session && showCart(c))
            .catch(() => {});
      } else if (event.type === "text") {
        streamed += event.delta;
        fill(text, ...rich(streamed));
      } else if (event.type === "restart") streamed = "";
      else if (event.type === "done") {
        fill(text, ...rich(event.reply));
        waiting =
          event.outcome === "awaiting_confirmation"
            ? "order"
            : event.outcome === "awaiting_cart_replacement"
              ? "replace"
              : null;
        if (event.outcome === "order_placed") toast("Order placed.");
      } else if (event.type === "error") throw new ApiError(500, event.error.code, event.error.message);
      scrollDown();
    }
  } catch (e) {
    if (mine !== session) return;
    const lost = e instanceof ApiError && (e.status === 0 || sent);
    fill(
      text,
      h("p", { class: "error" }, messageOf(e)),
      lost &&
        h("p", null, "Your cart and orders on this page are up to date. Check them before you try again."),
    );
    // The message was refused before Genie read it, so it can be sent again.
    if (!lost) {
      box.value = message;
      keepDraft(message);
    }
  }
  if (reached) await refresh();
  if (mine !== session) return;
  setBusy(false);
  askForYes(el, waiting);
  scrollDown();
  if (matchMedia("(pointer: fine)").matches) box.focus();
}

// ---------- Start ----------

/** The heading and the explanation for each state. */
const CONNECTION = /** @type {Record<import("./connect.js").ConnectionState, [string, string]>} */ ({
  connecting: ["Connecting", "Saying hello to Twiggy."],
  waking: ["Waking up the kitchen", "Twiggy rests when nobody is ordering. This can take about a minute."],
  database: ["Checking database", "The kitchen is awake. Fetching the menus."],
  ready: ["Ready", "Come on in."],
  failed: ["Connection failed", "Twiggy did not answer. Check your internet connection, then try again."],
});
const STAGES = /** @type {const} */ (["connecting", "waking", "database", "ready"]);

/** The waiting screen. Only its status changes, so that typing is not interrupted. */
function waitingScreen() {
  const status = h("div", { class: "status", role: "status" });
  const stages = h("ol", { class: "stages", "aria-hidden": "true" });
  const retry = h("div");
  const el = h(
    "main",
    { class: "waiting-room" },
    h(
      "div",
      { class: "pot", "aria-hidden": "true" },
      h("i"),
      h("i"),
      h("i"),
      h("img", { src: "/icon.svg", alt: "", width: 88, height: 88 }),
    ),
    status,
    stages,
    retry,
    h(
      "label",
      null,
      "What would you like to eat?",
      h("textarea", {
        rows: 2,
        maxlength: 1000,
        placeholder: "Something spicy under ₹300",
        value: store.getItem(DRAFT),
        oninput: (/** @type {any} */ e) => keepDraft(e.currentTarget.value),
      }),
      h("small", { class: "hint" }, "Type now if you like. Your message will be waiting in the chat."),
    ),
  );
  /** @param {import("./connect.js").ConnectionState} state @param {string} [why] */
  const show = (state, why) => {
    el.dataset.state = state;
    const at = STAGES.findIndex((s) => s === state);
    fill(status, h("h1", null, CONNECTION[state][0]), h("p", null, why ?? CONNECTION[state][1]));
    fill(
      stages,
      STAGES.map((s, i) => h("li", { class: i < at ? "done" : i === at ? "now" : "" }, CONNECTION[s][0])),
    );
    fill(retry, state === "failed" && h("button", { class: "primary", onclick: begin }, "Try again"));
  };
  return { el, show };
}

async function begin() {
  const screen = waitingScreen();
  let shown = false;
  const reveal = () => {
    if (!shown) fill(root, screen.el);
    shown = true;
  };
  // A quick start goes straight to the page, without a flash of this screen.
  const soon = window.setTimeout(reveal, 500);
  try {
    if (!(await waitUntilReady({ onState: (state) => screen.show(state) }))) return reveal();
    options = await api.options();
    // Long enough to be read.
    if (shown) await new Promise((resolve) => setTimeout(resolve, 500));
    clearTimeout(soon);
    if (store.getItem(TOKEN)) await showMain();
    else showWelcome();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return;
    screen.show("failed", messageOf(e));
    reveal();
  } finally {
    clearTimeout(soon);
  }
}
void begin();
