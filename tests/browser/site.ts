// The real server and the real page in Google Chrome. Only the language model and the browser's speech are scripted.
import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { type Browser, type BrowserContextOptions, chromium, type Page } from "playwright-core";
import { createApp } from "../../apps/server/src/app.ts";
import { type FakeStep, fakeProvider, type LlmProvider } from "../../packages/genie/src/index.ts";
import { createTestCommerce } from "../integration/commerce.ts";

export const DESKTOP = { viewport: { width: 1280, height: 800 } };
export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

export type Site = Awaited<ReturnType<typeof openSite>>;

export async function openSite() {
  const t = await createTestCommerce();
  let llm: LlmProvider = fakeProvider([]);
  const app = createApp(t.ctx, {
    clientKey: () => Math.random().toString(),
    allowedHosts: ["localhost", "127.0.0.1"],
    // The script can change between two tests.
    llm: { name: "fake", model: "scripted", stream: (request) => llm.stream(request) },
  });
  const server = await new Promise<ServerType>((resolve) => {
    const s = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve(s));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let browser: Browser;
  try {
    browser = await chromium.launch(
      // Another browser with the same engine, such as Brave or Edge.
      process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : { channel: "chrome" },
    );
  } catch (error) {
    server.close();
    await t.drop();
    throw error;
  }
  return {
    url,
    script: (steps: FakeStep[]) => (llm = fakeProvider(steps)),
    /** The same, but every answer waits until the returned function is called. */
    scriptHeld(steps: FakeStep[]) {
      const inner = fakeProvider(steps);
      let release = () => {};
      const released = new Promise<void>((done) => (release = done));
      llm = {
        ...inner,
        async *stream(request) {
          await released;
          yield* inner.stream(request);
        },
      };
      return release;
    },
    advance: t.advance,
    /** A new visitor with an own storage. */
    async visit(options: BrowserContextOptions = DESKTOP, before?: (page: Page) => Promise<unknown>) {
      const context = await browser.newContext({ reducedMotion: "reduce", ...options });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await before?.(page);
      await page.goto(url);
      await page.locator(".landing").waitFor();
      return { page, errors, close: () => context.close() };
    },
    async close() {
      await browser.close();
      await new Promise((done) => server.close(done));
      await t.drop();
    },
  };
}

/** The only field of the profile that has no first choice. */
export const fillProfile = (page: Page) => page.getByLabel("Delivery address").fill("12 Test Road");
/** Through the guest form, with its first choices, to the chat. */
export async function tryOut(page: Page, url: string) {
  await page.goto(`${url}/#/try`);
  await fillProfile(page);
  await page.getByRole("button", { name: "Start eating" }).click();
  await page.locator("#text").waitFor();
}
