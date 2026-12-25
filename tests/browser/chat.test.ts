import type { BrowserContextOptions, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DESKTOP, openSite, PHONE, type Site, tryOut } from "./site.ts";

let site: Site;
beforeAll(async () => {
  site = await openSite();
});
afterAll(() => site?.close());

const LONG = Array.from({ length: 30 }, (_, i) => `- Dish ${i + 1}, which has a rather long name`).join("\n");
const phone = (width: number, height: number) => ({ ...PHONE, viewport: { width, height } });
const TABLET = { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true };

/** The browser's own speech. The test decides what is heard, and ends every reading. */
const SPEECH = `
  window.SpeechRecognition = window.webkitSpeechRecognition = class {
    start() { window.ear = this; setTimeout(() => this.onstart?.({}), 5); }
    stop() { setTimeout(() => this.onend?.({}), window.slow ?? 5); }
    abort() { setTimeout(() => this.onend?.({}), 5); }
  };
  window.hear = (transcript, isFinal, confidence = 0.9) =>
    window.ear.onresult({ results: [Object.assign([{ transcript, confidence }], { isFinal })] });
  window.said = [];
  window.queue = [];
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  Object.defineProperty(window, "speechSynthesis", { value: {
    getVoices: () => [{ name: "Heera", lang: "en-IN", voiceURI: "heera", localService: true }],
    speak(u) { said.push(u.text); queue.push(u); if (queue.length === 1) setTimeout(() => u.onstart?.(), 5); },
    cancel() { queue.length = 0; },
  } });
  localStorage.setItem("twiggy.voice", JSON.stringify({ explained: true, ...window.chosen }));`;

async function chat(options: BrowserContextOptions, before = "", prepare?: (page: Page) => Promise<unknown>) {
  const visit = await site.visit(options, async (page) => {
    await page.addInitScript(before + SPEECH);
    await prepare?.(page);
  });
  await tryOut(visit.page, site.url);
  return visit;
}
async function ask(page: Page, text: string, answer: string, call?: { name: string; arguments: object }) {
  site.script([...(call ? [{ calls: [call] }] : []), { text: answer }]);
  await page.locator("#text").fill(text);
  await page.locator("#send").click();
  await page.locator(".reader").last().waitFor();
  await page.locator("#send:enabled").waitFor();
}
interface Look {
  log: number;
  bar: number;
  send: number;
  left: number;
  wide: number;
  tall: number;
}
const look = (page: Page) =>
  page.evaluate<Look>(`(() => {
    const at = (s) => document.querySelector(s).getBoundingClientRect();
    const log = document.querySelector("#log");
    const bar = document.querySelector(".bar");
    return { log: at("#log").height, bar: at(".bar").top, send: at("#send").bottom,
      left: log.scrollHeight - log.scrollTop - log.clientHeight,
      wide: Math.max(document.documentElement.scrollWidth - innerWidth, bar.scrollWidth - bar.clientWidth, log.scrollWidth - log.clientWidth),
      tall: document.documentElement.scrollHeight - innerHeight };
  })()`);
const phases = (page: Page) =>
  page.evaluate("[...document.querySelectorAll('.reader')].map((b) => b.dataset.phase)");
const said = (page: Page) => page.evaluate<string[]>("said");

describe.each([
  [320, 568],
  [360, 640],
  [390, 844],
  [430, 932],
])("a phone of %i × %i", (width, height) => {
  it("gives the conversation most of the screen, with and without a keyboard", async () => {
    const { page, errors, close } = await chat(phone(width, height));
    // With a number on the cart button, which makes the header as wide as it gets.
    const dosas = { name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 12, mode: "add" } };
    await ask(page, "What is there?", LONG, dosas);
    expect(await page.locator("#cart-button").innerText()).toContain("12");
    const idle = await look(page);
    expect(idle.log).toBeGreaterThan(height * 0.7);
    expect(idle).toMatchObject({ bar: 0, wide: 0, tall: 0 });
    expect(idle.left).toBeLessThan(2);
    expect(await page.locator(".main-nav").isVisible()).toBe(false);

    await page.locator("#text").click();
    await page.setViewportSize({ width, height: height - 270 });
    await expect.poll(async () => (await look(page)).send).toBeLessThanOrEqual(height - 270);
    await expect.poll(async () => (await look(page)).left).toBeLessThan(2);
    const typing = await look(page);
    expect(typing.log).toBeGreaterThan(120);
    expect(typing).toMatchObject({ bar: 0, wide: 0, tall: 0 });

    await page.setViewportSize({ width, height });
    await expect.poll(async () => (await look(page)).send).toBeGreaterThan(height - 30);
    await page.locator("#mic").click();
    await page.getByText("Listening", { exact: true }).waitFor();
    await page.evaluate(
      "hear('ek masala dosa aur do idli add kar do, bina mirchi ke, jaldi se '.repeat(4), false)",
    );
    const listening = await look(page);
    expect(listening.log).toBeGreaterThan(height * 0.45);
    expect(listening).toMatchObject({ wide: 0, tall: 0 });
    expect(errors).toEqual([]);
    await close();
  });
});

describe("the chat on a phone", () => {
  it("stays in the part that a keyboard over the page leaves free", async () => {
    // As in Safari: the page keeps its size, and only the visible part gets smaller and moves.
    const { page, close } = await chat(
      phone(390, 844),
      `const view = Object.assign(new EventTarget(), { width: 390, height: 844, offsetTop: 0, scale: 1 });
       Object.defineProperty(window, "visualViewport", { value: view });
       window.keyboard = (height, offsetTop) => { Object.assign(view, { height, offsetTop }); view.dispatchEvent(new Event("resize")); };`,
    );
    await ask(page, "What is there?", LONG);
    await page.locator("#text").click();
    await page.evaluate("keyboard(500, 120)");
    await expect.poll(async () => (await look(page)).left).toBeLessThan(2);
    const open = await look(page);
    expect(open.bar).toBe(120);
    expect(open.send).toBeLessThanOrEqual(620);
    expect(open.send).toBeGreaterThan(590);
    await page.evaluate("keyboard(844, 0)");
    const closed = await look(page);
    expect(closed.bar).toBe(0);
    expect(closed.send).toBeGreaterThan(810);
    await close();
  });

  it("does not move someone who reads an older message", async () => {
    const { page, close } = await chat(phone(390, 844));
    await ask(page, "What is there?", LONG);
    await page.evaluate("document.querySelector('#log').scrollTop = 0");
    await page.waitForTimeout(100);
    await page.setViewportSize({ width: 390, height: 500 });
    await page.waitForTimeout(100);
    expect(await page.evaluate("document.querySelector('#log').scrollTop")).toBe(0);
    await close();
  });

  it("leads back, and keeps the conversation and the draft", async () => {
    const { page, close } = await chat(phone(390, 844));
    await ask(page, "What is there?", "A lot.");
    await page.locator("#text").fill("and a dosa");
    await page.getByRole("button", { name: "Back" }).click();
    await page.locator("#page-shops").waitFor();
    expect(await page.locator(".main-nav").isVisible()).toBe(true);
    await page.locator(".main-nav a", { hasText: "Genie" }).click();
    expect(await page.locator(".bubble.user").allTextContents()).toEqual(["What is there?"]);
    expect(await page.locator("#text").inputValue()).toBe("and a dosa");
    await page.locator("#cart-button").click();
    await page.locator("#side.open").waitFor();
    await page.locator("#side .close").click();
    expect(await page.locator("#side.open").count()).toBe(0);
    await page.reload();
    await page.locator(".reader").waitFor();
    expect(await page.locator(".bubble.user").allTextContents()).toEqual(["What is there?"]);
    await close();
  });
});

it.each([
  ["tablet", TABLET],
  ["desktop", DESKTOP],
] as const)("keeps the tabs, the words on Send and the languages on a %s", async (_, size) => {
  const { page, close } = await chat(size);
  await ask(page, "What is there?", LONG);
  expect(await page.locator("#back").isVisible()).toBe(false);
  expect(await page.locator(".main-nav").isVisible()).toBe(true);
  expect(await page.locator("#send").innerText()).toBe("Send");
  expect(await page.locator(".voice-options").isVisible()).toBe(true);
  expect(await look(page)).toMatchObject({ bar: 0, wide: 0, tall: 0 });
  await close();
});

describe("reading aloud", () => {
  it("plays, pauses and goes on, one reply at a time", async () => {
    const { page, errors, close } = await chat(PHONE);
    await ask(page, "one", "The first reply.");
    await ask(page, "two", "The second reply.");
    expect([await said(page), await phases(page)]).toEqual([[], ["idle", "idle"]]);
    const first = page.locator(".reader").first();
    await first.click();
    await expect.poll(() => phases(page)).toEqual(["playing", "idle"]);
    expect(await first.getAttribute("aria-label")).toBe("Pause reading");
    await first.click();
    expect(await phases(page)).toEqual(["paused", "idle"]);
    await first.click();
    await expect.poll(() => phases(page)).toEqual(["playing", "idle"]);
    await page.locator(".reader").last().click();
    await expect.poll(() => phases(page)).toEqual(["idle", "playing"]);
    expect(await said(page)).toEqual(["The first reply.", "The first reply.", "The second reply."]);
    await page.evaluate("queue[0].onend()");
    expect(await phases(page)).toEqual(["idle", "idle"]);
    expect(errors).toEqual([]);
    await close();
  });

  it("ends for the microphone, for a new message and for another page", async () => {
    const { page, close } = await chat(PHONE);
    await ask(page, "one", "The first reply.");
    const play = async () => {
      await page.locator(".reader").first().click();
      await expect.poll(async () => ((await phases(page)) as string[])[0]).toBe("playing");
    };
    await play();
    await page.locator("#mic").click();
    expect(await phases(page)).toEqual(["idle"]);
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.locator("#voice").waitFor({ state: "hidden" });
    await play();
    await ask(page, "two", "The second reply.");
    expect(await phases(page)).toEqual(["idle", "idle"]);
    await play();
    await page.getByRole("button", { name: "Back" }).click();
    await expect.poll(() => phases(page)).toEqual(["idle", "idle"]);
    await close();
  });

  it("reads new replies by itself once that is chosen in the sound menu", async () => {
    const { page, close } = await chat(PHONE);
    await page.locator(".bar .sound-button").click();
    await page.getByRole("switch", { name: "Read new replies aloud" }).click();
    expect(await page.locator("#sound select").isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    await ask(page, "one", "The first reply.");
    await expect.poll(() => phases(page)).toEqual(["playing"]);
    expect(await said(page)).toEqual(["The first reply."]);
    await close();
  });

  /** The server offers Twiggy's voice from ElevenLabs. No request leaves the test. */
  const twiggy = (answer: { status: number; code?: string }) => async (page: Page) => {
    await page.route("**/api/options", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: { ...((await response.json()) as object), voice: { listen: false, speak: true } },
      });
    });
    await page.route("**/api/voice/speak", (route) =>
      answer.status === 200
        ? route.fulfill({ contentType: "application/octet-stream", body: Buffer.alloc(24_000 * 2 * 20) })
        : route.fulfill({
            status: answer.status,
            json: { error: { code: answer.code, message: "No.", details: { reason: "quota" } } },
          }),
    );
  };
  it("uses Twiggy's voice from ElevenLabs, with pause", async () => {
    const { page, errors, close } = await chat(PHONE, "", twiggy({ status: 200 }));
    await ask(page, "one", "The first reply.");
    const button = page.locator(".reader");
    await button.click();
    await expect.poll(() => phases(page)).toEqual(["playing"]);
    await button.click();
    expect(await phases(page)).toEqual(["paused"]);
    await button.click();
    expect(await phases(page)).toEqual(["playing"]);
    expect(await said(page)).toEqual([]);
    expect(errors).toEqual([]);
    await close();
  });
  it("goes on with the browser's voice when ElevenLabs refuses", async () => {
    const { page, errors, close } = await chat(PHONE, "", twiggy({ status: 503, code: "VOICE_UNAVAILABLE" }));
    await ask(page, "one", "The first reply.");
    await page.locator(".reader").click();
    await page.getByText("Twiggy's own voice is not available now.").first().waitFor();
    await expect.poll(() => phases(page)).toEqual(["playing"]);
    expect(await said(page)).toEqual(["The first reply."]);
    expect(errors).toEqual([]);
    await close();
  });
});

describe("speaking a message on a phone", () => {
  const press = async (page: Page) => {
    await page.locator("#mic").click();
    await page.getByRole("button", { name: "Done" }).waitFor();
  };
  const sent = (page: Page) => page.locator(".bubble.user").allTextContents();

  it("says each step, and lets the user change the transcript", async () => {
    const { page, errors, close } = await chat(
      PHONE,
      "window.slow = 400; window.chosen = { tongue: 'hinglish' };",
    );
    await press(page);
    expect(await page.evaluate("ear.lang")).toBe("en-IN");
    expect(await page.locator("#voice").innerText()).toContain("Hinglish");
    await page.evaluate("hear('do dosa add kar do', true)");
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByText("Processing").waitFor();
    await page.getByText("Transcript ready").waitFor();
    expect(await sent(page)).toEqual([]);
    site.script([{ text: "Done." }]);
    await page.locator("#text").fill("teen dosa add kar do");
    await page.locator("#send").click();
    await page.locator(".reader").waitFor();
    expect(await sent(page)).toEqual(["teen dosa add kar do"]);
    expect(errors).toEqual([]);
    await close();
  });

  it("warns about a transcript it is not sure of, never sends it, and can take it back", async () => {
    const { page, close } = await chat(PHONE);
    await page.locator("#text").fill("Please");
    await press(page);
    await page.evaluate("hear('add for dosa', true, 0.2)");
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByText("Please check this").waitFor();
    await page.waitForTimeout(300);
    expect(await sent(page)).toEqual([]);
    await page.getByRole("button", { name: "Remove the transcript" }).click();
    expect(await page.locator("#text").inputValue()).toBe("Please");
    expect(await page.locator("#voice").isVisible()).toBe(false);
    await close();
  });

  it("leaves the box alone after Cancel", async () => {
    const { page, close } = await chat(PHONE);
    await press(page);
    await page.evaluate("hear('two dosas', false)");
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.locator("#voice").waitFor({ state: "hidden" });
    expect(await page.locator("#text").inputValue()).toBe("");
    await close();
  });

  it("explains a blocked microphone, and typing still works", async () => {
    const { page, errors, close } = await chat(phone(320, 568));
    await press(page);
    await page.evaluate("ear.onerror({ error: 'not-allowed' }); ear.onend({})");
    await page.getByText("The microphone is blocked").waitFor();
    expect(await look(page)).toMatchObject({ wide: 0, tall: 0 });
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    await page.locator("#voice").waitFor({ state: "hidden" });
    await ask(page, "typed", "Fine.");
    expect(await sent(page)).toEqual(["typed"]);
    expect(errors).toEqual([]);
    await close();
  });
});
