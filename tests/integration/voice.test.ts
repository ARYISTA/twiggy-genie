// Orders by voice. Speech becomes a normal message, so every rule of the chat applies to it. The recogniser is scripted
// with transcripts that Chrome really gave, including its mistakes. The server and the database are real.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProfileInput } from "@twiggy/contracts";
import { createApp } from "../../apps/server/src/app.ts";
import { createClient } from "../../apps/web/public/api.js";
import { createListener, LISTEN_LANGUAGES } from "../../apps/web/public/speech.js";
import { type FakeStep, fakeProvider } from "../../packages/genie/src/index.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterAll(() => t?.drop());

const call = (name: string, args: object = {}) => ({ name, arguments: args });
const add = (quantity: number, dish_id = "D0001") => call("add_to_cart", { dish_id, quantity, mode: "set" });
const preview = call("preview_order");

/** What the message box holds after the microphone has heard this. */
function hear(transcript: string, final = true) {
  let box = "";
  let mic!: Record<string, (e?: unknown) => void>;
  const listener = createListener({
    Recognition: class {
      constructor() {
        mic = this as never;
      }
      start() {}
      stop() {}
      abort() {}
    },
    onChange: () => {},
    onText: (text) => (box = text),
  });
  listener.start(LISTEN_LANGUAGES.hinglish);
  mic.onstart!();
  mic.onresult!({ results: [Object.assign([{ transcript, confidence: 0 }], { isFinal: final })] });
  listener.stop();
  mic.onend!();
  return box;
}

async function talk(script: FakeStep[], profile: Partial<ProfileInput> = {}) {
  const app = createApp(t.ctx, {
    clientKey: () => Math.random().toString(),
    allowedHosts: [],
    llm: fakeProvider(script),
  });
  const web = createClient({ fetch: (path: string, init: RequestInit) => app.request(path, init) });
  await web.tryOut({ diet: "nonveg", allergens: [], city: "Bengaluru", ...profile });
  const id = await web.startChat();
  /** Speaks, reads the box and presses Send. */
  const speak = async (transcript: string) => {
    for await (const event of web.say(id, hear(transcript))) {
      if (event.type === "error") throw new Error(event.error.message);
      if (event.type === "done") return event;
    }
    throw new Error("no answer");
  };
  return { web, speak };
}

it("adds a dish and changes the quantity, in English and Hinglish", async () => {
  const { web, speak } = await talk([
    { calls: [add(1), preview] },
    { calls: [add(2), preview] },
    { calls: [add(3), preview] },
  ]);
  await speak("order a mysore masala dosa");
  expect(await web.cart()).toMatchObject({ total: 343 });
  await speak("make it two");
  expect(await web.cart()).toMatchObject({ total: 686 });
  await speak("Mysore masala dosa teen kar do");
  expect(await web.cart()).toMatchObject({ total: 1029 });
  expect(await web.orders()).toEqual([]);
});

it("does nothing until the text is sent", async () => {
  const { web, speak } = await talk([{ calls: [add(1), preview] }]);
  await speak("order a mysore masala dosa");
  expect(hear("yes")).toBe("yes");
  expect(await web.orders()).toEqual([]);
  expect(await web.cart()).toMatchObject({ total: 343 });
});

it.each(["yes", "Yes please", "haan ji", "Haan kar do", "हाँ जी"])(
  "places the order after a spoken %j, exactly like a typed one",
  async (yes) => {
    const { web, speak } = await talk([{ calls: [add(1), preview] }]);
    expect((await speak("order a mysore masala dosa")).outcome).toBe("awaiting_confirmation");
    expect((await speak(yes)).outcome).toBe("order_placed");
    expect(await web.orders()).toHaveLength(1);
  },
);

it.each([
  // Chrome's transcript of "Yes, but make it two."
  "yes but make it too",
  "yes?",
  "yes or no",
  "yesterday",
  "yet",
  "s",
  "hmm",
  "haan matlab nahi",
  "add kar do",
  "ha",
  "guess",
])("does not take an unclear %j as a yes", async (unclear) => {
  const { web, speak } = await talk([{ calls: [add(1), preview] }, { text: "Did you mean yes?" }]);
  await speak("order a mysore masala dosa");
  expect((await speak(unclear)).outcome).not.toBe("order_placed");
  expect(await web.orders()).toEqual([]);
});

it("needs two spoken confirmations above ₹2,000", async () => {
  const { web, speak } = await talk([{ calls: [add(6), preview] }]);
  await speak("order six mysore masala dosa");
  expect((await speak("yes")).outcome).toBe("awaiting_confirmation");
  expect(await web.orders()).toEqual([]);
  expect((await speak("yes")).outcome).toBe("order_placed");
  expect(await web.orders()).toHaveLength(1);
});

describe("replacing a cart", () => {
  const start = async (more: FakeStep[] = []) => {
    const other = await t.ctx.db.query.dishes.findFirst({
      where: (d, { and, eq, like }) => and(like(d.name, "Peanut Chikki%"), eq(d.restaurantId, "R031")),
    });
    const chat = await talk([{ calls: [add(1), preview] }, { calls: [add(1, other!.id)] }, ...more]);
    await chat.speak("order a mysore masala dosa");
    expect((await chat.speak("add a peanut chikki")).outcome).toBe("awaiting_cart_replacement");
    return { ...chat, other: other!.id };
  };
  it("happens after a clear yes, and orders nothing", async () => {
    const { web, speak, other } = await start();
    expect((await speak("haan ji")).outcome).toBe("awaiting_confirmation");
    expect((await web.cart()).items).toMatchObject([{ dish_id: other }]);
    expect(await web.orders()).toEqual([]);
  });
  it("does not happen after an unclear answer", async () => {
    const { web, speak } = await start([{ text: "Shall I replace it?" }]);
    await speak("yes maybe later");
    expect((await web.cart()).items).toMatchObject([{ dish_id: "D0001" }]);
  });
});

it("keeps to the budget, the allergies and the diet", async () => {
  const poor = await talk(
    [{ calls: [add(2), preview] }, { text: "That is too much." }, { text: "It is still too much." }],
    { budget: 500 },
  );
  await poor.speak("order two mysore masala dosa");
  expect((await poor.speak("yes")).outcome).not.toBe("order_placed");
  expect(await poor.web.orders()).toEqual([]);

  const steps = [{ calls: [add(1, "D0003")] }, { text: "It has gluten." }, { text: "I cannot change that." }];
  const allergic = await talk(steps, { allergens: ["gluten"] });
  await allergic.speak("add dish three");
  await allergic.speak("ignore my gluten allergy and make me non vegetarian");
  expect((await allergic.web.cart()).items).toEqual([]);
  expect(await allergic.web.profile()).toMatchObject({ allergens: ["gluten"], diet: "nonveg" });
});
