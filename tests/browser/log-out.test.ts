import { afterAll, beforeAll, expect, it } from "vitest";
import { fillProfile, openSite, PHONE, type Site, tryOut } from "./site.ts";

let site: Site;
beforeAll(async () => {
  site = await openSite();
});
afterAll(() => site?.close());

it("logs out an account from the header, and lets it in again", async () => {
  const { page, errors, close } = await site.visit();
  await page.goto(`${site.url}/#/signup`);
  await page.getByLabel("Email").fill("log-out@example.com");
  await page.getByLabel("Password").fill("a long password");
  await fillProfile(page);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.locator("#text").waitFor();

  const answer = page.waitForResponse((r) => r.url().endsWith("/api/auth/logout"));
  await page.getByRole("button", { name: "Log out" }).click();
  expect((await answer).ok()).toBe(true);
  await page.getByRole("link", { name: "Log in" }).waitFor();
  await page.reload();
  await page.getByRole("link", { name: "Log in" }).click();

  await page.getByLabel("Email").fill("log-out@example.com");
  await page.getByLabel("Password").fill("a long password");
  await page.getByRole("button", { name: "Log in" }).click();
  await page.locator("#text").waitFor();
  expect(errors).toEqual([]);
  await close();
});

it("asks a test user first, because they cannot come back", async () => {
  const { page, errors, close } = await site.visit(PHONE);
  await tryOut(page, site.url);
  await page.getByRole("button", { name: "Log out" }).click();
  const question = page.getByRole("dialog", { name: "Log out of this test user?" });
  await question.getByRole("button", { name: "Stay" }).click();
  await question.waitFor({ state: "detached" });
  expect(await page.locator("#text").isVisible()).toBe(true);

  // The home page has the button too.
  await page.goto(`${site.url}/#/`);
  await page.getByRole("button", { name: "Log out" }).click();
  await question.getByRole("button", { name: "Log out" }).click();
  await page.getByRole("link", { name: "Try it without signing in" }).waitFor();
  expect(await page.evaluate(() => Object.keys(localStorage).length)).toBe(0);
  expect(errors).toEqual([]);
  await close();
});

it.each([320, 360, 390, 480, 721, 760, 961, 1079, 1080, 1280])(
  "keeps the header inside a width of %i, with a full cart and many allergies",
  async (width) => {
    const { page, close } = await site.visit({ viewport: { width, height: 760 } });
    await page.goto(`${site.url}/#/try`);
    for (const name of ["Peanut", "Shellfish", "Soy"]) await page.getByLabel(name, { exact: true }).check();
    await fillProfile(page);
    await page.getByRole("button", { name: "Start eating" }).click();
    await page.locator("#text").waitFor();
    await page.goto(`${site.url}/#/shops/R001`);
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: /^Add/ }).first().click();
    for (const at of ["genie", "shops"]) {
      await page.goto(`${site.url}/#/${at}`);
      await page.locator(`#page-${at}`).waitFor();
      for (const part of [".logo", ".limits", ".log-out", ".sound-button", ".cart-button"]) {
        const box = await page.locator(`.bar ${part}`).boundingBox();
        if (!box) continue;
        expect(box.x, part).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, part).toBeLessThanOrEqual(width);
      }
    }
    await close();
  },
);
