import type { Page, Route } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LlmError } from "../../packages/genie/src/index.ts";
import { DESKTOP, openSite, PHONE, type Site, tryOut } from "./site.ts";

let site: Site;
beforeAll(async () => {
  site = await openSite();
});
afterAll(() => site?.close());

const HELLO = { text: "Hello there." };
const box = (page: Page) => page.locator("#text");
const sent = (page: Page) => page.locator(".bubble.user").allTextContents();
const settled = (page: Page) => page.locator("#send:enabled").waitFor();
const draft = (page: Page) => page.evaluate("sessionStorage.getItem('twiggy.draft')");
const focused = (page: Page) => page.evaluate("document.activeElement?.id");
const refuse = (status: number, code: string) => (route: Route) =>
  route.fulfill({ status, json: { error: { code, message: "Refused." } } });

async function chat(options = DESKTOP, before?: (page: Page) => Promise<unknown>) {
  const visit = await site.visit(options, before);
  await tryOut(visit.page, site.url);
  return visit;
}
/** Holds the answer back until the test lets it go. */
async function hold(page: Page) {
  let release = () => {};
  const free = new Promise<void>((resolve) => (release = resolve));
  let requests = 0;
  await page.route("**/messages", async (route) => {
    requests++;
    await free;
    await route.continue();
  });
  return { release, requests: () => requests };
}

describe.each([
  ["desktop", DESKTOP],
  ["phone", PHONE],
] as const)("the message box on a %s", (name, size) => {
  it.each(["Enter", "Send"])("is empty at once after %s, while Genie still works", async (how) => {
    site.script([HELLO]);
    const { page, errors, close } = await chat(size);
    const wait = await hold(page);
    await box(page).click();
    await box(page).pressSequentially("masala dosa");
    if (how === "Enter") await page.keyboard.press("Enter");
    else await page.locator("#send").click();
    expect(await box(page).inputValue()).toBe("");
    expect(await draft(page)).toBeNull();
    expect(await page.locator("#send").isDisabled()).toBe(true);
    if (name === "desktop") expect(await focused(page)).toBe("text");
    wait.release();
    await settled(page);
    expect(await box(page).inputValue()).toBe("");
    expect(await sent(page)).toEqual(["masala dosa"]);
    expect(wait.requests()).toBe(1);
    expect(errors).toEqual([]);
    await close();
  });

  it("stays empty when the keyboard was still holding the last word", async () => {
    site.script([HELLO]);
    const { page, close } = await chat(size);
    // On an iPhone, a tap on a button does not take the focus away from the keyboard.
    await page.evaluate(
      "document.getElementById('send').addEventListener('mousedown', (e) => e.preventDefault())",
    );
    await box(page).click();
    await box(page).pressSequentially("masala ");
    const keyboard = await page.context().newCDPSession(page);
    const word = { text: "dosa", selectionStart: 4, selectionEnd: 4 };
    await keyboard.send("Input.imeSetComposition", word);
    let finished = false;
    await page.exposeFunction("finished", () => (finished = true));
    await page.evaluate(
      "document.getElementById('text').addEventListener('compositionend', () => finished())",
    );
    await page.evaluate("document.getElementById('send').click()");
    await settled(page);
    // The word was finished before the box was emptied, so the keyboard has nothing left to write.
    expect(finished).toBe(true);
    expect(await box(page).inputValue()).toBe("");
    expect(await draft(page)).toBeNull();
    expect(await sent(page)).toEqual(["masala dosa"]);
    await close();
  });
});

describe("the message box", () => {
  it("sends when the keyboard turns Enter into a line break inside a word", async () => {
    site.script([HELLO]);
    const { page, close } = await chat();
    await box(page).click();
    const keyboard = await page.context().newCDPSession(page);
    await keyboard.send("Input.imeSetComposition", { text: "dosa", selectionStart: 4, selectionEnd: 4 });
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await sent(page)).toEqual(["dosa"]);
    expect(await box(page).inputValue()).toBe("");
    await close();
  });

  it("starts a new line with Shift+Enter and sends all lines with Enter", async () => {
    site.script([HELLO]);
    const { page, close } = await chat();
    await box(page).pressSequentially("one dosa");
    await page.keyboard.press("Shift+Enter");
    await box(page).pressSequentially("one idli");
    expect(await box(page).inputValue()).toBe("one dosa\none idli");
    expect(await sent(page)).toEqual([]);
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await sent(page)).toEqual(["one dosa\none idli"]);
    expect(await box(page).inputValue()).toBe("");
    await close();
  });

  it("keeps the next message while Genie works, says so, and sends each message once", async () => {
    site.script([HELLO, HELLO]);
    const { page, close } = await chat();
    const wait = await hold(page);
    await box(page).pressSequentially("first");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await box(page).pressSequentially("second");
    await page.keyboard.press("Enter");
    await page.getByText("Genie is still answering").waitFor();
    expect(await box(page).inputValue()).toBe("second");
    await expect.poll(wait.requests).toBe(1);
    wait.release();
    await settled(page);
    expect(await box(page).inputValue()).toBe("second");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await sent(page)).toEqual(["first", "second"]);
    expect(wait.requests()).toBe(2);
    expect(await box(page).inputValue()).toBe("");
    await close();
  });

  it.each([
    ["the server refuses it", "**/messages", refuse(429, "RATE_LIMITED")],
    ["no conversation can start", "**/conversations", (route: Route) => route.abort()],
  ])("gives the message back when %s", async (_, path, fail) => {
    const { page, close } = await chat();
    await page.route(path, fail);
    await box(page).pressSequentially("one dosa");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await box(page).inputValue()).toBe("one dosa");
    expect(await draft(page)).toBe("one dosa");
    await close();
  });

  it("does not write a refused message over the next one", async () => {
    const { page, close } = await chat();
    let release = () => {};
    const free = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/messages", async (route) => (await free, await refuse(429, "RATE_LIMITED")(route)));
    await box(page).pressSequentially("first");
    await page.keyboard.press("Enter");
    await box(page).pressSequentially("second");
    release();
    await settled(page);
    expect(await box(page).inputValue()).toBe("second");
    await page.getByRole("button", { name: "Edit this message" }).click();
    expect(await box(page).inputValue()).toBe("first\nsecond");
    await close();
  });

  it("never puts back a message that Genie may have read, but offers it", async () => {
    const { page, close } = await chat();
    await page.route("**/messages", (route) => route.abort());
    await box(page).pressSequentially("yes");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await box(page).inputValue()).toBe("");
    await page.getByRole("button", { name: "Edit this message" }).click();
    expect(await box(page).inputValue()).toBe("yes");
    expect(await sent(page)).toEqual(["yes"]);
    await close();
  });

  it("offers the message again when no model could answer, and sends nothing by itself", async () => {
    const down = () => {
      throw new LlmError("fake", "unavailable", "Down.");
    };
    site.script([down, HELLO]);
    const { page, close } = await chat();
    await box(page).pressSequentially("masala dosa");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await sent(page)).toEqual(["masala dosa"]);
    await page.getByRole("button", { name: "Edit this message" }).click();
    expect(await box(page).inputValue()).toBe("masala dosa");
    await page.keyboard.press("Enter");
    await page.getByText("Hello there.").waitFor();
    expect(await sent(page)).toEqual(["masala dosa", "masala dosa"]);
    await close();
  });

  it("keeps the message when the session has ended", async () => {
    const { page, close } = await chat();
    await page.route("**/conversations", refuse(401, "UNAUTHENTICATED"));
    await box(page).pressSequentially("one dosa");
    await page.keyboard.press("Enter");
    await page.getByText("Genie is holding your message: “one dosa”").waitFor();
    await close();
  });

  it("shows the conversation again after a reload, with an empty box", async () => {
    site.script([HELLO]);
    const { page, close } = await chat();
    await box(page).pressSequentially("hello");
    await page.keyboard.press("Enter");
    await settled(page);
    await page.reload();
    await page.locator(".bubble.user").waitFor();
    expect(await sent(page)).toEqual(["hello"]);
    expect(await box(page).inputValue()).toBe("");
    await close();
  });
});

describe("voice", () => {
  /** A browser with its own recogniser, which hears what the test says. */
  const ears = (page: Page) =>
    page.addInitScript(`
      window.SpeechRecognition = window.webkitSpeechRecognition = class {
        start() { window.ear = this; setTimeout(() => this.onstart?.({}), 5); }
        stop() { setTimeout(() => this.onend?.({}), 5); }
        abort() { this.stop(); }
      };
      window.hear = (transcript, isFinal) =>
        window.ear.onresult({ results: [Object.assign([{ transcript, confidence: 0.9 }], { isFinal })] });
      localStorage.setItem("twiggy.voice", JSON.stringify({ explained: true }));`);
  const listening = async (page: Page) => {
    await page.locator("#mic").click();
    await page.getByRole("button", { name: "Done" }).waitFor();
  };

  it("fills the box after what was typed, and sends it only when asked", async () => {
    site.script([HELLO]);
    const { page, errors, close } = await chat(DESKTOP, ears);
    await box(page).fill("Please");
    await listening(page);
    await page.evaluate("hear('add one masala dosa', true)");
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByText("Transcript ready").waitFor();
    expect(await box(page).inputValue()).toBe("Please add one masala dosa");
    expect(await sent(page)).toEqual([]);
    await page.locator("#send").click();
    expect(await box(page).inputValue()).toBe("");
    await settled(page);
    expect(await sent(page)).toEqual(["Please add one masala dosa"]);
    expect(errors).toEqual([]);
    await close();
  });

  it("writes nothing more into the box when the message was sent while listening", async () => {
    site.script([HELLO]);
    const { page, close } = await chat(DESKTOP, ears);
    await box(page).fill("one dosa");
    await listening(page);
    await page.evaluate("hear('and something else', false)");
    await page.locator("#send").click();
    await settled(page);
    expect(await sent(page)).toEqual(["one dosa"]);
    expect(await box(page).inputValue()).toBe("");
    await close();
  });
});
