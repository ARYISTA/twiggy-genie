// A reply that is still being made, and one that never ends because the server stopped.
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { type FakeStep, fakeProvider, type LlmProvider } from "../../packages/genie/src/index.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";
import { chat } from "../support/genie-client.ts";

let t: TestCommerce;
beforeAll(async () => {
  t = await createTestCommerce();
});
afterEach(() => void vi.useRealTimers());
afterAll(() => t?.drop());

const add = { name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1, mode: "set" } };
const preview = { name: "preview_order" };

/** A chat in which answer number `held` waits for `release`. */
async function withHeld(script: FakeStep[], held: number) {
  const inner = fakeProvider(script);
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  let calls = 0;
  const llm: LlmProvider = {
    ...inner,
    async *stream(request) {
      if (++calls === held) await released;
      yield* inner.stream(request);
    },
  };
  return { ...(await chat(t, llm)), release };
}

it("returns the message that is being answered", async () => {
  const c = await withHeld([{ text: "Hello." }], 1);
  expect((await c.history()).pending_message).toBeNull();
  const reply = await c.post("hi there");
  expect(await c.history()).toMatchObject({
    pending_message: { text: "hi there", interrupted: false },
    turns: [],
  });
  c.release();
  await c.events(reply);
  expect(await c.history()).toMatchObject({ pending_message: null, turns: [{ user: "hi there" }] });
});

it("unlocks the chat soon after a crash, and drops an answer that comes too late", async () => {
  // The script goes on with the second message, because the first waits.
  const c = await withHeld([{ text: "Second." }, { text: "First, too late." }], 1);
  const lost = await c.post("hello there");
  expect((await c.post("good evening")).status).toBe(409);
  t.advance(0.5);
  expect((await c.history()).pending_message).toEqual({ text: "hello there", interrupted: true });
  expect((await c.say("good evening")).reply).toBe("Second.");
  c.release();
  expect((await c.events(lost)).at(-1)).toMatchObject({
    type: "error",
    error: { code: "CONVERSATION_BUSY" },
  });
  const { turns, pending_message } = await c.history();
  expect(turns.map((x) => x.user)).toEqual(["good evening"]);
  expect(pending_message).toBeNull();
});

it("keeps the chat locked for as long as Genie works", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const c = await withHeld([{ text: "Done." }], 1);
  const reply = await c.post("a slow one");
  for (let i = 0; i < 4; i++) {
    t.advance(0.4);
    vi.advanceTimersByTime(10_000);
    await expect.poll(async () => (await c.history()).pending_message?.interrupted).toBe(false);
  }
  expect((await c.post("another")).status).toBe(409);
  c.release();
  await c.events(reply);
  expect((await c.history()).turns).toHaveLength(1);
});

it("shows a message as interrupted when answering it failed", async () => {
  const c = await chat(t, []);
  await c.events(await c.post("hello"));
  expect((await c.history()).pending_message).toEqual({ text: "hello", interrupted: true });
});

it("takes out every waiting question before it answers", async () => {
  const c = await withHeld(
    [
      { calls: [add, preview] },
      { calls: [{ name: "track_order" }] },
      (r) => {
        const { order_id } = r.messages.findLast((m) => m.role === "tool")!.result as { order_id: string };
        return { calls: [{ name: "cancel_order", arguments: { order_id } }] };
      },
      { text: "Okay." },
    ],
    4,
  );
  await c.say("a dosa");
  await c.say("yes");
  await c.say("cancel my order");
  expect((await c.history()).awaiting_cancellation).toBe(true);
  const reply = await c.post("wait, what else is there?");
  // After a crash now, a yes must not cancel the order.
  expect((await c.history()).awaiting_cancellation).toBe(false);
  c.release();
  await c.events(reply);
});
