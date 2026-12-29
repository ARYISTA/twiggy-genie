// The conversation with Genie: messages, the ticket of tool steps, and the buttons for a yes.
import { ApiError } from "./api.js";
import { food, genie, genieHead } from "./art.js";
import { cartChanged, refresh } from "./cart.js";
import { waitUntilReady } from "./connect.js";
import { orderPlaced } from "./orders.js";
import { go } from "./app.js";
import { headShot, hop, mascot, pose } from "./mascot.js";
import { sound } from "./sound.js";
import { alive, icon, isStill, pixels, reveal } from "./stage.js";
import { api, app, CHAT, draft, keepDraft, store } from "./state.js";
import { $, during, fill, h, messageOf, rich, toast, words } from "./ui.js";
import {
  edited,
  microphone,
  readAloud,
  reader,
  render,
  resetVoice,
  sending,
  tongueRow,
  voicePanel,
} from "./voice.js";

// ---------- Genie's face ----------

/** @type {import("./art.js").Mood} */
let mood = "idle";
let moodTimer = 0;
let saying = "";
/** @param {import("./art.js").Mood} next @param {string} [says] @param {number} [backAfterMs] */
function feel(next, says = "Ready for your order", backAfterMs = 0) {
  const changed = mood !== next;
  mood = next;
  saying = says;
  clearTimeout(moodTimer);
  if (backAfterMs) moodTimer = window.setTimeout(() => feel("idle"), backAfterMs);
  const line = $("genie-says");
  if (line && line.textContent !== says) line.textContent = says;
  if (changed && next !== "idle") document.querySelectorAll(".genie-now").forEach(hop);
  // The slow clock is off for people who asked for less motion, but the face still tells the state.
  if (isStill())
    document
      .querySelectorAll(".genie-now")
      .forEach((el) => faces(el)(0).paintOn(/** @type {HTMLCanvasElement} */ (el)));
}
const faces = (/** @type {Element} */ el) => (el.classList.contains("whole") ? whole : head);
const whole = (/** @type {number} */ f) => genie(mood, pose(mood, f));
const head = (/** @type {number} */ f) => genieHead(mood, pose(mood, f));

/** Genie's face before it began to listen or talk. @type {[import("./art.js").Mood, string] | null} */
let beneath = null;
/** Listening and talking cover the face for as long as they last. Null brings it back. @param {import("./art.js").Mood | null} next @param {string} [says] */
export function wear(next, says = "") {
  if (next) {
    // A celebration would have ended by itself.
    beneath ??= moodTimer && mood !== "idle" ? ["idle", "Ready for your order"] : [mood, saying];
    feel(next, says);
  } else if (beneath) {
    const [before, words] = beneath;
    beneath = null;
    feel(before, words);
  }
}
export const talkingHead = () => alive(head, 1, "genie-now");

/** Genie notices something outside the chat. Its own work comes first. @param {import("./art.js").Mood} next @param {string} says @param {number} ms */
export function react(next, says, ms) {
  if (!app.busy && !beneath && !document.querySelector(".choices")) feel(next, says, ms);
}

// ---------- The message box ----------

/** A phone's keyboard, or one for Hindi, still holds the last word. */
let composing = false;
let shift = false;
/**
 * What the user wrote. An unfinished word is finished first: otherwise the keyboard would write it again into the box
 * that sending has just emptied.
 */
function written() {
  const box = $("text");
  if (composing) {
    const focused = document.activeElement === box;
    box.blur();
    if (focused) box.focus();
    composing = false;
  }
  return box.value;
}
function submit() {
  if (app.busy && $("text").value.trim())
    return toast(
      opening
        ? "Your chat is still opening. Your message stays here until you send it."
        : "Genie is still answering. Your next message stays here until you send it.",
    );
  void send(written());
}
/** Back into the box, before anything written since. @param {string} message */
function putBack(message) {
  const box = $("text");
  box.value = [message, box.value.trim()].filter(Boolean).join("\n").slice(0, box.maxLength);
  keepDraft(box.value);
}
/** On a phone, focus would open the keyboard over the answer. */
const focusBox = () => {
  if (matchMedia("(pointer: fine)").matches && !$("page-genie").hidden) $("text").focus();
};

// ---------- The page ----------

/** The newest message is in view. Then it stays there when the keyboard opens or an answer grows. */
let atEnd = true;
export function chatPage() {
  let height = 0;
  const log = h("div", {
    id: "log",
    role: "log",
    "aria-live": "polite",
    "aria-label": "Conversation",
    tabindex: 0,
    onscroll: () => {
      // When a keyboard opens, some browsers report a scroll that the user did not make.
      if (log.clientHeight === height) atEnd = log.scrollHeight - log.scrollTop - height < 60;
    },
  });
  new ResizeObserver(() => {
    height = log.clientHeight;
    follow();
  }).observe(log);
  return h(
    "main",
    { class: "page chat", id: "page-genie" },
    h("h2", { class: "unseen", tabindex: -1 }, "Genie"),
    log,
    h(
      "div",
      { class: "counter" },
      h("div", { class: "keeper" }, alive(whole, 2, "genie-now whole"), h("p", { id: "genie-says" })),
      voicePanel(),
      h(
        "form",
        {
          id: "composer",
          class: app.options.genie ? "" : "off",
          onsubmit: (/** @type {any} */ e) => (e.preventDefault(), submit()),
        },
        app.options.genie && microphone(),
        h("textarea", {
          id: "text",
          rows: 1,
          maxlength: 1000,
          "aria-label": "Message to Genie",
          placeholder: "What are you craving?",
          value: draft(),
          oninput: (/** @type {any} */ e) => {
            keepDraft(e.currentTarget.value);
            edited();
            react("greet", "Go on", 2500);
          },
          oncompositionstart: () => (composing = true),
          oncompositionend: () => (composing = false),
          onkeydown: (/** @type {KeyboardEvent} */ e) => {
            shift = e.shiftKey;
            // Inside an unfinished word, Enter may only choose that word.
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing)
              (e.preventDefault(), $("composer").requestSubmit());
          },
          onbeforeinput: (/** @type {InputEvent} */ e) => {
            // The keyboard did not use that Enter for its word, or it is a phone's, which often names no key.
            if (e.inputType === "insertLineBreak" && !shift)
              (e.preventDefault(), $("composer").requestSubmit());
          },
        }),
        h("button", { class: "primary", id: "send" }, icon("send"), h("span", null, "Send")),
      ),
      app.options.genie && tongueRow(),
    ),
  );
}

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
/** @type {Record<string, import("./art.js").Mood>} */
const MOOD = { search_restaurants: "search", get_menu: "search", view_cart: "search", track_order: "search" };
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
  // The first sentence says what happened. The rest tells the model what to do next.
  const why = result && !result.ok ? result.result?.error?.message?.split(/(?<=\.)\s/)[0] : null;
  return h(
    "li",
    { class: state },
    h("span", null, `${state === "ok" ? after : now}${about(args, result?.result)}`),
    result && h("small", null, state === "refused" ? "not done" : `${Math.round(result.ms)} ms`),
    why && h("small", { class: "why" }, why),
  );
}
const scrollDown = () => ($("log").scrollTop = $("log").scrollHeight);
/** Not when the user has scrolled up to read something. */
const follow = () => atEnd && scrollDown();

/** @param {string} text */
function userBubble(text) {
  $("greeting")?.remove();
  const el = h("div", { class: "bubble user" }, text);
  $("log").append(el);
  return el;
}
/** One answer: the tool steps first, then the text and, if Genie waits for a yes, the buttons. */
function answerBubble(live = false) {
  const steps = h("ul", { class: "tools", "aria-label": "What Genie did" });
  const text = h("div", { class: "text" });
  const el = h("div", { class: "bubble genie" }, steps, text);
  // Only the latest answer has a face that moves.
  document.querySelectorAll(".face .genie-now").forEach((old) => old.replaceWith(headShot()));
  $("log").append(
    h(
      "div",
      { class: "answer" },
      h("div", { class: "face" }, live ? alive(head, 1, "genie-now") : headShot()),
      el,
    ),
  );
  return { el, steps, text };
}
export function forgetChoices() {
  document.querySelectorAll(".choices").forEach((el) => el.remove());
  document.querySelectorAll(".waiting").forEach((el) => el.classList.remove("waiting"));
}

/** @param {any} el @param {"order" | "replace" | "cancel" | null} waiting */
function askForYes(el, waiting) {
  if (!waiting) return;
  const [yes, no, noText] =
    waiting === "order"
      ? ["Yes, place this order", "Not now", "No, don't order it."]
      : waiting === "cancel"
        ? ["Yes, cancel the order", "Keep my order", "No, keep my order."]
        : ["Yes, replace my cart", "Keep my cart", "No, keep my cart as it is."];
  el.classList.add("waiting");
  feel("idle", waiting === "order" ? "Waiting for your yes" : "One question for you");
  // The same words as typed by hand. The server alone decides what they confirm.
  el.append(
    h(
      "div",
      { class: "choices" },
      h("button", { class: "primary", onclick: () => send("yes") }, yes),
      h("button", { onclick: () => send(noText) }, no),
    ),
  );
}

function greet() {
  const ideas = [
    ["Something spicy under ₹300", "dosa"],
    ["A light lunch in 30 minutes", "salad"],
    ["Dessert under ₹150", "gulab"],
  ];
  fill(
    $("log"),
    h(
      "div",
      { id: "greeting" },
      mascot("idle", 2, { friendly: true }),
      h("p", { class: "display" }, app.options.genie ? "What are we eating?" : "Chat is off"),
      h(
        "p",
        null,
        app.options.genie
          ? "I keep to your diet, allergies and budget. Nothing is ordered until you say yes."
          : "No language model is set up on this server. You can still order from the restaurants.",
      ),
      app.options.genie
        ? h(
            "div",
            { class: "ideas" },
            ideas.map(([idea = "", dish = ""]) =>
              h("button", { onclick: () => send(idea) }, pixels(food(dish), 1), idea),
            ),
          )
        : h("button", { class: "primary", onclick: () => go("shops") }, "See restaurants"),
    ),
  );
}

/** Shows that Genie works on an answer. @param {HTMLElement} text @param {string} what */
const thinkingIn = (text, what) =>
  fill(
    text,
    h(
      "p",
      { class: "thinking" },
      what,
      h("span", { class: "dots", "aria-hidden": "true" }, h("i"), h("i"), h("i")),
    ),
  );
/** Puts a message that was not answered back into the box. @param {string} message */
const editAgain = (message) =>
  h(
    "button",
    {
      type: "button",
      class: "again",
      onclick: (/** @type {any} */ click) => {
        click.currentTarget.remove();
        putBack(message);
        $("text").focus();
      },
    },
    "Edit this message",
  );

/** @typedef {import("./api.js").Conversation} Conversation */
/** A stored answer. @param {Conversation["turns"][number]} turn @param {ReturnType<typeof answerBubble>} bubble */
function showAnswer(turn, { el, steps, text }) {
  steps.append(...turn.trace.map((/** @type {any} */ t) => step(t.tool, t.arguments, t)));
  fill(text, ...rich(turn.reply));
  el.after(reader(turn.reply) || "");
  return el;
}

/** Counts the calls of `openChat`. Only the latest may change the page. */
let opened = 0;
/** The earlier messages are not here yet. A new one would appear above them, so it has to wait. */
let opening = false;
const ASK_AGAIN_MS = 1500;
const MISSES_ALLOWED = 5;

export async function openChat() {
  const mine = app.session;
  const load = ++opened;
  const stale = () => mine !== app.session || load !== opened;
  resetVoice();
  greet();
  feel("idle");
  const id = store.getItem(CHAT);
  opening = Boolean(id && app.options.genie);
  setBusy(opening);
  if (!id || !opening) return;
  feel("think", "Opening your chat");
  /** @type {Awaited<ReturnType<typeof showChat>>} */
  let shown = null;
  try {
    shown = await showChat(id, stale);
  } catch (e) {
    if (stale()) return;
    if (e instanceof ApiError && e.status === 404) store.removeItem(CHAT);
    else toast(messageOf(e));
  }
  if (stale()) return;
  opening = false;
  setBusy(false);
  feel("idle");
  if (!shown) return;
  if (shown.interrupted) feel("help", "I need a hand", 8000);
  else if (shown.el) {
    const { chat, el } = shown;
    askForYes(
      el,
      chat.awaiting_confirmation
        ? "order"
        : chat.awaiting_cart_replacement
          ? "replace"
          : chat.awaiting_cancellation
            ? "cancel"
            : null,
    );
  }
  scrollDown();
}
/**
 * Shows the stored messages. If Genie is still answering the last one, for example after a reload, it waits for that
 * answer. Null when the page has moved on. @param {string} id @param {() => boolean} stale
 */
async function showChat(id, stale) {
  let chat = await api.chat(id);
  if (stale()) return null;
  /** @type {HTMLElement | null} */
  let el = null;
  chat.turns.forEach((turn, i) => {
    userBubble(turn.user);
    el = showAnswer(turn, answerBubble(i === chat.turns.length - 1));
  });
  while (chat.pending_message) {
    const { text: message, interrupted } = chat.pending_message;
    const before = chat.turns.length;
    userBubble(message);
    const bubble = answerBubble(true);
    el = bubble.el;
    let reached = true;
    if (!interrupted) {
      opening = false;
      thinkingIn(bubble.text, "Genie is thinking");
      feel("think", "Thinking");
      scrollDown();
      const next = await answered(id, before, stale);
      if (stale()) return null;
      reached = next !== null;
      if (next) {
        chat = next;
        // What Genie did in the meantime may have changed the cart or the orders.
        await refresh();
        if (stale()) return null;
      }
    }
    const [answer, ...more] = chat.turns.slice(before);
    if (!answer) {
      fill(
        bubble.text,
        h(
          "p",
          { class: "error" },
          reached
            ? "Genie was interrupted and did not finish this answer."
            : "No connection to Twiggy. Genie may still have answered.",
        ),
        h(
          "p",
          null,
          reached
            ? "Check your cart and orders before you try again."
            : "Reload the page to see the answer before you try again.",
        ),
        editAgain(message),
      );
      return { chat, el, interrupted: true };
    }
    showAnswer(answer, bubble);
    for (const turn of more) {
      userBubble(turn.user);
      el = showAnswer(turn, answerBubble(true));
    }
  }
  return { chat, el, interrupted: false };
}
/** Asks until the message is answered or interrupted. Null when the server cannot be reached. @param {string} id @param {number} before @param {() => boolean} stale */
async function answered(id, before, stale) {
  let misses = 0;
  while (!stale() && misses < MISSES_ALLOWED) {
    await new Promise((done) => setTimeout(done, ASK_AGAIN_MS));
    if (stale()) break;
    try {
      const chat = await api.chat(id);
      misses = 0;
      if (chat.turns.length > before || !chat.pending_message || chat.pending_message.interrupted)
        return chat;
    } catch {
      misses++;
    }
  }
  return null;
}
export async function newChat(/** @type {any} */ e) {
  await during(e.currentTarget, async () => {
    store.removeItem(CHAT);
    await openChat();
  });
}
function setBusy(/** @type {boolean} */ on) {
  app.busy = on;
  $("send").disabled = on || !app.options.genie;
  $("text").disabled = !app.options.genie;
  /** @type {NodeListOf<HTMLButtonElement>} */
  const buttons = document.querySelectorAll(".choices button, .ideas button, [data-act]");
  for (const button of buttons) button.disabled = on || "blocked" in button.dataset;
  render();
}

/** The names of the connection states. Also used by the waiting screen. @type {Record<import("./connect.js").ConnectionState, [string, string]>} */
export const CONNECTION = {
  connecting: ["Connecting", "Saying hello to Twiggy."],
  waking: ["Waking up the kitchen", "Twiggy rests when nobody is ordering. This can take about a minute."],
  database: ["Checking database", "The kitchen is awake. Fetching the menus."],
  ready: ["Ready", "Come on in."],
  failed: ["Connection failed", "Twiggy did not answer. Check your internet connection, then try again."],
};
/** After this long without an answer, the server or its database may have gone to sleep. */
const MAY_SLEEP_AFTER_MS = 4 * 60_000;

export async function send(/** @type {string} */ raw) {
  const message = raw.trim();
  if (!message || app.busy || !app.options.genie) return;
  const mine = app.session;
  go("genie");
  sending();
  forgetChoices();
  setBusy(true);
  const box = $("text");
  if (box.value.trim() === message) {
    box.value = "";
    keepDraft("");
  }
  focusBox();
  reveal(userBubble(message));
  const { el, steps, text } = answerBubble(true);
  reveal(el);
  const thinking = (/** @type {string} */ what) => thinkingIn(text, what);
  thinking("Genie is thinking");
  feel("think", "Thinking");
  sound.play("genie_thinking");
  scrollDown();
  /** @type {any} */
  let open = null;
  /** @type {"order" | "replace" | "cancel" | null} */
  let waiting = null;
  let streamed = "";
  /** From here on, Genie may have the message, so it is never put back or sent again by itself. */
  let submitted = false;
  let sent = false;
  let reached = true;
  let placed = false;
  let refused = false;
  /** The complete reply, as the server has checked it. */
  let reply = "";
  try {
    // Asked before sending, because a message is sent only once.
    if (Date.now() - app.lastAnswer > MAY_SLEEP_AFTER_MS) {
      reached = await waitUntilReady({ onState: (state) => thinking(CONNECTION[state][0]) });
      if (mine !== app.session) return;
      if (!reached) throw new ApiError(503, "NOT_READY", "Twiggy did not answer. Your message was not sent.");
      thinking("Genie is thinking");
    }
    let id = store.getItem(CHAT);
    if (!id) store.setItem(CHAT, (id = await api.startChat()));
    submitted = true;
    for await (const event of api.say(/** @type {string} */ (id), message)) {
      if (mine !== app.session) return;
      sent = true;
      if (event.type === "tool_call") {
        open = { el: step(event.tool, event.arguments), args: event.arguments, tool: event.tool };
        steps.append(open.el);
        reveal(open.el);
        feel(MOOD[event.tool] ?? "cook", DOING[event.tool]?.[0]);
      } else if (event.type === "tool_result") {
        const done = step(event.tool, open?.tool === event.tool ? open.args : null, event);
        // A call that Genie's own rules refused has no start event.
        if (open?.tool === event.tool) open.el.replaceWith(done);
        else steps.append(done);
        open = null;
        refused = !event.ok;
        feel("think", "Thinking");
        if (event.ok && ["add_to_cart", "clear_cart"].includes(event.tool))
          void api
            .cart()
            .then((c) => mine === app.session && cartChanged(c))
            .catch(() => {});
      } else if (event.type === "text") {
        streamed += event.delta;
        fill(text, ...rich(streamed));
        feel("idle", "Talking");
      } else if (event.type === "restart") streamed = "";
      else if (event.type === "done") {
        reply = event.reply;
        // Never sent again by itself: the reply says what was already done.
        fill(text, ...rich(event.reply), event.outcome === "model_failed" && editAgain(message));
        waiting =
          event.outcome === "awaiting_confirmation"
            ? "order"
            : event.outcome === "awaiting_cart_replacement"
              ? "replace"
              : event.outcome === "awaiting_cancellation"
                ? "cancel"
                : null;
        placed = event.outcome === "order_placed";
        if (placed) feel("celebrate", "Order placed", 6000);
        else if (event.outcome === "model_failed") feel("help", "I need a hand", 8000);
        else if (refused && !waiting) feel("confused", "That did not work out", 6000);
        else feel("idle");
      } else if (event.type === "error") throw new ApiError(500, event.error.code, event.error.message);
      follow();
    }
  } catch (e) {
    if (mine !== app.session) {
      // The session ended, so the message was refused. It waits in the box until the user has logged in again.
      if (e instanceof ApiError && e.status === 401) keepDraft([message, draft()].filter(Boolean).join("\n"));
      return;
    }
    feel("help", "I need a hand", 8000);
    sound.play("error");
    const lost = sent || (submitted && e instanceof ApiError && e.status === 0);
    const again = lost || Boolean(box.value.trim());
    fill(
      text,
      h("p", { class: "error" }, messageOf(e)),
      lost &&
        h("p", null, "Your cart and orders on this page are up to date. Check them before you try again."),
      again && editAgain(message),
    );
    // The message was refused before Genie read it, so it can be sent again. Newer words in the box stay as they are.
    if (!again) putBack(message);
  }
  if (reached) await refresh();
  if (mine !== app.session) return;
  setBusy(false);
  const speaker = reply && reader(reply);
  if (speaker) el.after(speaker);
  askForYes(el, waiting);
  if (placed) {
    el.append(
      h("div", { class: "choices" }, h("button", { onclick: () => go("orders") }, "Track this order")),
    );
    orderPlaced();
  }
  follow();
  if (speaker) readAloud(speaker);
  // Not away from something that the user has moved on to.
  if (document.activeElement === document.body) focusBox();
}
