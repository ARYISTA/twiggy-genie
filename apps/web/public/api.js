// Talks to the Twiggy API. No page code here, so the tests run the same file against the real server.

/**
 * @import * as Contracts from "@twiggy/contracts"
 * @typedef {{ genie: boolean, voice: { listen: boolean, speak: boolean }, diets: Contracts.Diet[], allergens: string[], cities: { name: Contracts.City, lat: number, lng: number }[] }} Options
 * @typedef {{ conversation_id: string, awaiting_confirmation: boolean, awaiting_cart_replacement: boolean, awaiting_cancellation: boolean, pending_message: { text: string, interrupted: boolean } | null, turns: { user: string, reply: string, trace: Contracts.TraceEntry[] }[] }} Conversation
 */

export class ApiError extends Error {
  /**
   * @param {number} status 0 when no answer arrived, so the request may or may not have worked
   * @param {string} code
   * @param {string} message
   * @param {unknown} [details]
   */
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Reads server-sent events, also when one arrives in several pieces.
 * @param {ReadableStream<Uint8Array>} body
 * @returns {AsyncGenerator<any>}
 */
export async function* readEvents(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const parts = rest.split(/\r?\n\r?\n/);
      rest = parts.pop() ?? "";
      if (done && rest.trim()) parts.push(rest);
      for (const part of parts) {
        const data = part
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data) yield JSON.parse(data);
      }
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * @param {{ fetch?: (path: string, init: RequestInit) => Response | Promise<Response>, token?: string | null, onSignedOut?: () => void }} [options]
 */
export function createClient({
  fetch: send = (path, init) => fetch(path, init),
  token = null,
  onSignedOut,
} = {}) {
  let bearer = token;

  /** @param {string} method @param {string} path @param {unknown} [body] JSON, or bytes as they are @param {AbortSignal} [signal] */
  async function open(method, path, body, signal) {
    const bytes = body instanceof Uint8Array;
    /** @type {Record<string, string>} */
    const headers = {};
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    if (body !== undefined) headers["Content-Type"] = bytes ? "application/octet-stream" : "application/json";
    let response;
    try {
      response = await send(path, {
        method,
        headers,
        ...(body !== undefined && {
          body: bytes ? /** @type {Uint8Array<ArrayBuffer>} */ (body) : JSON.stringify(body),
        }),
        ...(signal && { signal }),
      });
    } catch {
      throw new ApiError(0, "NETWORK", "No answer from the server. Check your connection.");
    }
    if (response.ok) return response;
    const error = (await response.json().catch(() => null))?.error;
    // A wrong password also gives 401, but then there is no session to end.
    if (response.status === 401 && bearer) {
      bearer = null;
      onSignedOut?.();
    }
    throw new ApiError(
      response.status,
      error?.code ?? "INTERNAL",
      error?.message ?? "Something went wrong. Try again.",
      error?.details,
    );
  }
  /** @param {string} method @param {string} path @param {unknown} [body] @param {AbortSignal} [signal] @returns {Promise<any>} */
  const call = async (method, path, body, signal) => {
    const text = await (await open(method, path, body, signal)).text();
    return text ? JSON.parse(text) : null;
  };
  /** @param {string} path @param {unknown} body */
  const start = async (path, body) => {
    bearer = null;
    bearer = (await call("POST", path, body)).token;
    return /** @type {string} */ (bearer);
  };

  return {
    /** @returns {Promise<Options>} */
    options: () => call("GET", "/api/options"),
    /** @param {Contracts.SignupInput} input */
    signUp: (input) => start("/api/auth/signup", input),
    /** @param {string} email @param {string} password */
    logIn: (email, password) => start("/api/auth/login", { email, password }),
    /** A new user without an email, as the competition's test token gives. @param {Contracts.ProfileInput} profile */
    tryOut: (profile) => start("/api/eval/token", profile),
    async logOut() {
      await call("POST", "/api/auth/logout").catch(() => {});
      bearer = null;
    },
    /** @returns {Promise<Contracts.Profile>} */
    profile: () => call("GET", "/api/profile"),
    /** @param {Contracts.ProfileUpdate} change @returns {Promise<Contracts.Profile>} */
    updateProfile: (change) => call("PATCH", "/api/profile", change),
    /** @param {Contracts.AddressInput} address @returns {Promise<Contracts.Address>} */
    addAddress: (address) => call("POST", "/api/profile/addresses", address),
    /**
     * Open restaurants with dishes that this user may order. The server applies the diet and allergies.
     * @param {Record<string, string | number | undefined>} filters
     * @returns {Promise<Contracts.SearchResult>}
     */
    restaurants: (filters) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(filters))
        if (value !== undefined && value !== "") query.set(key, String(value));
      return call("GET", `/api/restaurants?${query}`);
    },
    /** @param {string} id @returns {Promise<Contracts.MenuResult>} */
    menu: (id) => call("GET", `/api/restaurants/${encodeURIComponent(id)}/menu`),
    /**
     * One more of a dish. `expected` is the cart that the user sees, or the one they agreed to replace.
     * @param {string} dish_id
     * @param {{ expected?: Contracts.AddToCartInput["expected_cart"], replace?: boolean }} [options]
     * @returns {Promise<Contracts.Cart>}
     */
    addDish: (dish_id, { expected, replace = false } = {}) =>
      call("POST", "/api/cart/items", {
        dish_id,
        quantity: 1,
        mode: "add",
        replace_cart: replace,
        ...(expected && { expected_cart: expected }),
      }),
    /** @returns {Promise<Contracts.Cart>} */
    cart: () => call("GET", "/api/cart"),
    /**
     * Refused by the server if the cart is not the one that the user sees.
     * @param {Contracts.Cart} cart @param {string} dish_id @param {number} quantity
     * @returns {Promise<Contracts.Cart>}
     */
    setQuantity: (cart, dish_id, quantity) =>
      call("POST", "/api/cart/items", {
        dish_id,
        quantity,
        mode: "set",
        expected_cart: { cart_id: cart.cart_id, version: cart.version },
      }),
    /** @returns {Promise<Contracts.Cart>} */
    clearCart: () => call("DELETE", "/api/cart"),
    /** @returns {Promise<Contracts.Preview>} */
    preview: () => call("POST", "/api/orders/preview", {}),
    /** @param {string} confirmation_id @returns {Promise<Contracts.PlaceOrderResult>} */
    placeOrder: (confirmation_id) => call("POST", "/api/orders", { confirmation_id }),
    /** @returns {Promise<Contracts.TrackedOrder[]>} */
    orders: async () => (await call("GET", "/api/orders")).orders,
    /** Runs the simulator for one order at another speed. @param {string} id @param {Contracts.DemoSpeed} speed @returns {Promise<Contracts.TrackedOrder>} */
    setSpeed: (id, speed) => call("POST", `/api/orders/${encodeURIComponent(id)}/speed`, { speed }),
    /** Moves the simulation to the next step, if the order is still in the one the user sees. @param {string} id @param {string} from @returns {Promise<Contracts.TrackedOrder>} */
    skipStep: (id, from) => call("POST", `/api/orders/${encodeURIComponent(id)}/skip`, { from }),
    /** @param {string} id @returns {Promise<Contracts.Order>} */
    cancelOrder: (id) => call("POST", `/api/orders/${encodeURIComponent(id)}/cancel`),
    /** A one-time address for one recording. @param {string} tongue @param {AbortSignal} signal @returns {Promise<Contracts.ListenTicket>} */
    listen: (tongue, signal) => call("POST", "/api/voice/listen", { tongue }, signal),
    /** @param {Uint8Array<ArrayBuffer>} audio @param {string} tongue @param {AbortSignal} signal @returns {Promise<string>} */
    transcribe: async (audio, tongue, signal) =>
      (await call("POST", `/api/voice/transcribe?tongue=${tongue}`, audio, signal)).text,
    /** Genie's own voice, while it is being made. @param {string} text @param {AbortSignal} signal */
    speech: async (text, signal) =>
      /** @type {ReadableStream<Uint8Array>} */ (
        (await open("POST", "/api/voice/speak", { text }, signal)).body
      ),
    /** @returns {Promise<string>} */
    startChat: async () => (await call("POST", "/api/genie/conversations")).conversation_id,
    /** @param {string} id @returns {Promise<Conversation>} */
    chat: (id) => call("GET", `/api/genie/conversations/${encodeURIComponent(id)}`),
    /**
     * Sends a message once and yields Genie's events. It is never sent again by itself: it may have placed an order.
     * @param {string} id @param {string} text
     * @returns {AsyncGenerator<Contracts.GenieEvent>}
     */
    async *say(id, text) {
      const path = `/api/genie/conversations/${encodeURIComponent(id)}/messages`;
      const response = await open("POST", path, { text });
      let finished = false;
      try {
        for await (const event of readEvents(/** @type {ReadableStream<Uint8Array>} */ (response.body))) {
          finished = event.type === "done" || event.type === "error";
          yield event;
        }
      } catch {
        // Handled below.
      }
      if (!finished) throw new ApiError(0, "NETWORK", "The connection was lost before Genie finished.");
    },
  };
}
