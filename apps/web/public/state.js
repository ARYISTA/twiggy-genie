// What the pages share: the connection to the server and the last answers from it. No page code.
import { createClient } from "./api.js";

export const TOKEN = "twiggy.token";
export const CHAT = "twiggy.chat";
/** Text that was typed but not sent. */
const DRAFT = "twiggy.draft";
// Only for this tab, so a shared computer does not stay signed in.
export const store = window.sessionStorage;

export const app = {
  /** @type {any} */
  options: null,
  /** @type {any} */
  profile: null,
  /** @type {any} */
  cart: null,
  /** @type {any[]} */
  orders: [],
  /** True while Genie works. The cart cannot be changed by hand then. */
  busy: false,
  /** Changes with every sign-in and sign-out, so that late answers for an earlier user are dropped. */
  session: 0,
  /** When the server last answered. */
  lastAnswer: 0,
  /** Set by app.js. Called when the server no longer accepts the token. */
  signedOut: () => {},
  /** Set by cart.js. Loads the cart and the orders again. */
  refresh: async () => {},
  /** Set by shops.js. Called when the cart has changed, so that an open menu shows it. */
  cartShown: () => {},
};

export const api = createClient({
  token: store.getItem(TOKEN),
  fetch: async (path, init) => {
    const response = await fetch(path, init);
    app.lastAnswer = Date.now();
    return response;
  },
  onSignedOut: () => {
    const text = draft();
    store.clear();
    keepDraft(text);
    app.signedOut();
  },
});

/** `cuisine` by restaurant id, so an order can show the right shop. @type {Map<string, Promise<string>>} */
const cuisines = new Map();
/** @param {{ id: string, cuisine: string }} restaurant */
export const knowCuisine = ({ id, cuisine }) => void cuisines.set(id, Promise.resolve(cuisine));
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

export const draft = () => store.getItem(DRAFT) ?? "";
/** Keeps unsent text through waiting, signing in and a reload. */
export function keepDraft(/** @type {string} */ text) {
  if (text.trim()) store.setItem(DRAFT, text);
  else store.removeItem(DRAFT);
}
export const defaultAddress = () =>
  app.profile?.addresses.find((/** @type {any} */ a) => a.is_default) ?? null;
