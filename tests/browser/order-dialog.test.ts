// The review of an order when the offer ends, the answer is lost, or the user closes it too early.
import type { Page } from "playwright-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openSite, type Site, tryOut } from "./site.ts";

let site: Site;
beforeAll(async () => {
  site = await openSite();
});
afterAll(() => site?.close());

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name });
/** A visitor who looks at the review of an order. */
async function review(quantity = 1) {
  const visit = await site.visit();
  const { page } = visit;
  await tryOut(page, site.url);
  await page.evaluate(`(async () => {
    const headers = { Authorization: "Bearer " + sessionStorage.getItem("twiggy.token"), "Content-Type": "application/json" };
    const body = JSON.stringify({ dish_id: "D0001", quantity: ${quantity} });
    await fetch("/api/cart/items", { method: "POST", headers, body });
  })()`);
  await page.reload();
  await button(page, "Review order").click();
  await button(page, /^Place order for/).waitFor();
  return visit;
}
/** The server gets the order, but its answer waits for `release`, and is then lost or delivered. */
async function holdOrders(page: Page, lose: boolean) {
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  await page.route("**/api/orders", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const response = await route.fetch();
    await released;
    await (lose ? route.abort() : route.fulfill({ response }));
  });
  return release;
}

it("offers a new review when the offer has ended", async () => {
  const { page, errors, close } = await review();
  site.advance(11);
  await button(page, /^Place order for/).focus();
  await page.keyboard.press("Enter");
  await page.locator("dialog").getByText("This offer has ended, so nothing was ordered.").waitFor();
  expect(await page.locator("dialog .error").innerText()).not.toContain("confirmation id");
  expect(await page.evaluate("document.activeElement.textContent")).toBe("Review again");
  await page.keyboard.press("Enter");
  await button(page, /^Place order for/).click();
  await page.locator(".tracker").waitFor();
  expect(errors).toEqual([]);
  await close();
});

it("leads to the orders when the answer is lost", async () => {
  const { page, close } = await review();
  (await holdOrders(page, true))();
  await button(page, /^Place order for/).click();
  await page.locator("dialog").getByText("It is not clear whether the order went through.").waitFor();
  expect(await button(page, "Review again").count()).toBe(0);
  await button(page, "See my orders").click();
  await page.locator(".tracker").waitFor();
  expect(await page.locator("dialog").count()).toBe(0);
  await close();
});

it("still warns when the dialog was closed before the answer was lost", async () => {
  const { page, close } = await review();
  const release = await holdOrders(page, true);
  await button(page, /^Place order for/).click();
  await button(page, "Not now").click();
  // Nothing works any more, so the refresh fails too. Its message must not hide the warning.
  await page.route("**/api/cart", (route) => route.abort());
  release();
  await page.locator("#toast.shown").getByText("It is not clear whether the order went through.").waitFor();
  await close();
});

it("does not ask a second time after the first question was closed", async () => {
  const { page, errors, close } = await review(6);
  const release = await holdOrders(page, false);
  await button(page, /^Place order for/).click();
  await button(page, "Not now").click();
  release();
  await page.locator("#toast.shown").getByText("Nothing was ordered.").waitFor();
  expect(await page.locator("dialog").count()).toBe(0);
  expect(errors).toEqual([]);
  await close();
});
