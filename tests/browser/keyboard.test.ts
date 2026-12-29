// Everything by keyboard: the focus never gets lost, and changes are said in a status region.
import type { Page } from "playwright-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openSite, type Site, tryOut } from "./site.ts";

let site: Site;
beforeAll(async () => {
  site = await openSite();
});
afterAll(() => site?.close());

const DOSA = "Mysore Masala Dosa";
const focused = (page: Page) =>
  page.evaluate<string>(
    "document.activeElement === document.body ? 'BODY' : (document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent)",
  );
const expectFocus = (page: Page, name: string | RegExp) => expect.poll(() => focused(page)).toMatch(name);
const expectSaid = (page: Page, text: string) =>
  expect.poll(() => page.locator("#announcer").innerText()).toBe(text);
/** Presses Enter on a control, without the mouse. */
async function press(page: Page, name: string, within = "body") {
  await page.locator(within).getByRole("button", { name, exact: true }).focus();
  await page.keyboard.press("Enter");
}
async function menu() {
  const visit = await site.visit();
  await tryOut(visit.page, site.url);
  await visit.page.goto(`${site.url}/#/shops/R001`);
  await visit.page.locator('[data-dish="D0001"]').waitFor();
  return visit;
}

it("follows a dish from Add to the quantity buttons and back", async () => {
  const { page, errors, close } = await menu();
  await press(page, `Add ${DOSA}`, "#page-menu");
  await expectFocus(page, `One ${DOSA} more`);
  await expectSaid(page, `Added ${DOSA}. Cart total ₹343.`);
  await page.keyboard.press("Enter");
  await expectSaid(page, `Added ${DOSA}, now 2. Cart total ₹686.`);
  await expectFocus(page, `One ${DOSA} more`);
  await press(page, `One ${DOSA} less`, "#page-menu");
  await expectSaid(page, `Removed ${DOSA}, now 1. Cart total ₹343.`);
  await expectFocus(page, `One ${DOSA} less`);
  await page.keyboard.press("Enter");
  await expectSaid(page, "Your cart is empty.");
  await expectFocus(page, `Add ${DOSA}`);
  expect(errors).toEqual([]);
  await close();
});

it("stays in the cart, through a review and after clearing it", async () => {
  const { page, errors, close } = await menu();
  await press(page, `Add ${DOSA}`, "#page-menu");
  await press(page, "Review order", "#cart");
  await press(page, "Not now", "dialog");
  await expectFocus(page, "Review order");
  // The cart is drawn again while the dialog is open.
  await page.keyboard.press("Enter");
  await page.locator("dialog").waitFor();
  await page.evaluate("import('/cart.js').then((cart) => cart.refresh())");
  await page.keyboard.press("Escape");
  await expectFocus(page, "Review order");
  await press(page, "Clear cart", "#cart");
  await expectFocus(page, "Your cart");
  await expectSaid(page, "Your cart is empty.");
  expect(errors).toEqual([]);
  await close();
});

it("stays on the order while it is followed and cancelled", async () => {
  const { page, errors, close } = await menu();
  await press(page, `Add ${DOSA}`, "#page-menu");
  await press(page, "Review order", "#cart");
  await page.locator("dialog button.primary").focus();
  await page.keyboard.press("Enter");
  const cancel = page.locator("#tracking").getByRole("button", { name: "Cancel order" });
  await cancel.focus();
  // The page asks for the orders every 5 seconds. The answer is the same, so nothing is drawn again.
  await page.evaluate("document.activeElement.setAttribute('data-first', '')");
  await page.waitForResponse((r) => r.url().endsWith("/api/orders"));
  await page.waitForResponse((r) => r.url().endsWith("/api/orders"));
  expect(await page.locator("#tracking [data-first]").count()).toBe(1);
  await expectFocus(page, "Cancel order");
  // Drawn again because the restaurant accepted it.
  await page.evaluate(`(async () => {
    const headers = { Authorization: "Bearer " + sessionStorage.getItem("twiggy.token") };
    const { orders } = await (await fetch("/api/orders", { headers })).json();
    await fetch("/api/orders/" + orders[0].order_id + "/skip", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "PLACED" }),
    });
  })()`);
  await page.locator('.tracker[data-status="ACCEPTED"]').waitFor({ timeout: 15_000 });
  expect(await page.locator("#tracking [data-first]").count()).toBe(0);
  await expectFocus(page, "Cancel order");
  await page.keyboard.press("Enter");
  await press(page, "Cancel order", "dialog");
  await expectFocus(page, "This order was cancelled");
  expect(errors).toEqual([]);
  await close();
});

it("stays in the form after a wrong password", async () => {
  const { page, errors, close } = await site.visit();
  await page.goto(`${site.url}/#/login`);
  await page.getByLabel("Email").fill("nobody@example.com");
  await page.getByLabel("Password").fill("not the password");
  await press(page, "Log in", "form");
  await expect.poll(() => page.locator("form .error").innerText()).not.toBe("");
  await expectFocus(page, "Log in");
  expect(errors).toEqual([]);
  await close();
});
