// Reloading while Genie answers, and writing before the earlier messages are there.
import type { Page } from "playwright-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openSite, type Site, tryOut } from "./site.ts";

let site: Site;
beforeAll(async () => {
  site = await openSite();
});
afterAll(() => site?.close());

const write = async (page: Page, text: string) => {
  await page.locator("#text").fill(text);
  await page.locator("#send").click();
};
/** The page says "Genie is thinking" before the server has the message, and an earlier reload would lose it. */
const writeAndReload = async (page: Page, text: string) => {
  const accepted = page.waitForResponse("**/api/genie/conversations/*/messages");
  await write(page, text);
  await page.getByText("Genie is thinking").waitFor();
  await accepted;
  await page.reload();
};
const users = (page: Page) => page.locator(".bubble.user").allInnerTexts();
const CHAT = "**/api/genie/conversations/*";

it("shows the message and its answer after a reload during the reply", async () => {
  const { page, errors, close } = await site.visit();
  await tryOut(page, site.url);
  const release = site.scriptHeld([
    {
      calls: [
        { name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } },
        { name: "preview_order" },
      ],
    },
  ]);
  await writeAndReload(page, "a dosa please");
  await page.getByText("Genie is thinking").waitFor();
  expect(await users(page)).toEqual(["a dosa please"]);
  expect(await page.locator("#send").isDisabled()).toBe(true);
  release();
  await page.getByRole("button", { name: "Yes, place this order" }).click();
  await page.getByRole("button", { name: "Track this order" }).waitFor();
  expect(await users(page)).toEqual(["a dosa please", "yes"]);
  expect(await page.locator("#cart-button").innerText()).not.toContain("1");
  expect(errors).toEqual([]);
  await close();
});

it("says that an answer was interrupted, and lets the user go on", async () => {
  const { page, errors, close } = await site.visit();
  await tryOut(page, site.url);
  const release = site.scriptHeld([{ text: "Too late." }]);
  await writeAndReload(page, "a dosa please");
  await page.getByText("Genie is thinking").waitFor();
  // The clock of the server runs on, but nothing renews the lock, as after a crash.
  site.advance(1);
  await page.getByText("Genie was interrupted").waitFor();
  await page.getByRole("button", { name: "Edit this message" }).click();
  expect(await page.locator("#text").inputValue()).toBe("a dosa please");
  site.script([{ text: "Here I am." }]);
  await page.locator("#send").click();
  await page.getByText("Here I am.").waitFor();
  release();
  expect(errors).toEqual([]);
  await close();
});

it("does not call an answer interrupted when only the connection is lost", async () => {
  const { page, errors, close } = await site.visit();
  await tryOut(page, site.url);
  const release = site.scriptHeld([{ text: "Here I am." }]);
  await writeAndReload(page, "a dosa please");
  await page.getByText("Genie is thinking").waitFor();
  await page.route(CHAT, (route) => route.abort());
  await page.getByText("No connection to Twiggy").waitFor({ timeout: 20_000 });
  expect(await page.locator("#send").isEnabled()).toBe(true);
  release();
  await page.unroute(CHAT);
  await page.reload();
  await page.getByText("Here I am.").waitFor();
  expect(errors).toEqual([]);
  await close();
});

it("keeps a new message in the box until the earlier ones are shown", async () => {
  const { page, errors, close } = await site.visit();
  await tryOut(page, site.url);
  site.script([{ text: "One." }, { text: "Two." }]);
  await write(page, "hello there");
  await page.getByText("One.").waitFor();
  let open = () => {};
  const opened = new Promise<void>((done) => (open = done));
  await page.route(CHAT, async (route) => {
    await opened;
    await route.continue();
  });
  await page.reload();
  await page.locator("#text").fill("good evening");
  await page.locator("#text").press("Enter");
  await page.getByText("Your chat is still opening").waitFor();
  expect(await users(page)).toEqual([]);
  open();
  await page.locator("#send:enabled").click();
  await page.getByText("Two.").waitFor();
  expect(await users(page)).toEqual(["hello there", "good evening"]);
  expect(errors).toEqual([]);
  await close();
});
