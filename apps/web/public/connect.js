// Waits until the server can take orders. No page code here, so the tests run the same file.

/** @typedef {"connecting" | "waking" | "database" | "ready" | "failed"} ConnectionState */

export const TIMING = {
  /** Without any answer for this long, the server is probably asleep. */
  slowMs: 2500,
  /** One question is given up after this, and asked again. */
  attemptMs: 10_000,
  /** The pause between questions doubles from the first value to the last. */
  firstPauseMs: 1000,
  longestPauseMs: 8000,
  /** A free server needs about a minute to wake up. */
  giveUpMs: 120_000,
};

/**
 * Asks `/health/ready` until it says yes or the time is up. It only reads, so asking again is always safe.
 * @param {{ onState: (state: ConnectionState) => void, fetch?: (path: string, init: RequestInit) => Response | Promise<Response> }} options
 * @returns {Promise<boolean>} whether the server is ready
 */
export async function waitUntilReady({ onState, fetch: send = (path, init) => fetch(path, init) }) {
  const end = Date.now() + TIMING.giveUpMs;
  /** @type {ConnectionState | null} */
  let state = null;
  const show = (/** @type {ConnectionState} */ next) => {
    if (next !== state) onState((state = next));
  };
  show("connecting");
  const slow = setTimeout(() => state === "connecting" && show("waking"), TIMING.slowMs);
  try {
    for (let pause = TIMING.firstPauseMs; ; pause = Math.min(pause * 2, TIMING.longestPauseMs)) {
      const answer = await ask(send, Math.min(TIMING.attemptMs, end - Date.now()));
      if (answer === "ready") {
        show("ready");
        return true;
      }
      // Twiggy itself says "starting". Any other answer comes from the host in front of a sleeping server.
      show(answer === "starting" ? "database" : "waking");
      if (Date.now() + pause >= end) {
        show("failed");
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  } finally {
    clearTimeout(slow);
  }
}

/**
 * @param {(path: string, init: RequestInit) => Response | Promise<Response>} send
 * @param {number} limitMs
 * @returns {Promise<unknown>} the reported status, or null without a usable answer
 */
async function ask(send, limitMs) {
  const stop = new AbortController();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
      stop.abort();
    }, limitMs);
  });
  const answer = async () => {
    const response = await send("/health/ready", { cache: "no-store", signal: stop.signal });
    return (await response.json())?.status;
  };
  try {
    return await Promise.race([answer().catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}
