import type { Page } from "playwright-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openSite, type Site, tryOut } from "./site.ts";

let site: Site;
beforeAll(async () => {
  site = await openSite();
});
afterAll(() => site?.close());

async function shops() {
  const visit = await site.visit();
  await tryOut(visit.page, site.url);
  await visit.page.goto(`${site.url}/#/shops`);
  await visit.page.locator(".shop").first().waitFor();
  return visit;
}
const chips = (page: Page) => page.locator("#filters .chip").allInnerTexts();
const cuisineOnCards = (page: Page) =>
  page.evaluate<string[]>(
    "[...new Set([...document.querySelectorAll('.shop .facts > span:first-child')].map((s) => s.textContent))]",
  );
async function saveProfile(page: Page) {
  await page.locator("#limits").click();
  await page.locator("dialog").getByRole("button", { name: "Save", exact: true }).click();
  await page.locator("dialog").waitFor({ state: "detached" });
  await page.locator(".shop").first().waitFor();
}

it("keeps the chosen cuisine's button after the profile was saved", async () => {
  const { page, errors, close } = await shops();
  const before = await chips(page);
  const cuisine = page.locator("#filters .chip", { hasText: "South Indian" });
  await cuisine.click();
  await expect.poll(() => cuisineOnCards(page)).toEqual(["South Indian"]);
  await saveProfile(page);
  // All the others are back too, although the list is filtered.
  await expect.poll(() => chips(page)).toEqual(before);
  expect(await cuisine.getAttribute("aria-pressed")).toBe("true");
  expect(await cuisineOnCards(page)).toEqual(["South Indian"]);
  await cuisine.click();
  await expect.poll(async () => (await cuisineOnCards(page)).length).toBeGreaterThan(1);
  expect(errors).toEqual([]);
  await close();
});

it("opens a menu while a search is still waiting", async () => {
  const { page, errors, close } = await shops();
  await page.route("**/api/restaurants/*/menu", async (route) => {
    await new Promise((done) => setTimeout(done, 800));
    await route.continue();
  });
  // In one step, so that the menu is asked for before the search.
  await page.evaluate(`(() => {
    const box = document.querySelector(".finder input");
    box.value = "dosa";
    box.dispatchEvent(new Event("input"));
    location.hash = "#/shops/R001";
  })()`);
  await page.locator('[data-dish="D0001"]').waitFor();
  expect(errors).toEqual([]);
  await close();
});
