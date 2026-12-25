import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DESKTOP, fillProfile, openSite, PHONE, type Site, tryOut } from "./site.ts";

let site: Site;
beforeAll(async () => {
  site = await openSite();
});
afterAll(() => site?.close());

const SOURCE = "https://github.com/ARYISTA/twiggy-genie";
const SIZES = [
  ["a desktop", DESKTOP],
  ["a small laptop", { viewport: { width: 1024, height: 640 } }],
  ["a tablet", { viewport: { width: 820, height: 1100 } }],
  ["a phone", PHONE],
  ["a very small phone", { ...PHONE, viewport: { width: 320, height: 568 } }],
] as const;

/** WCAG contrast of an element's text on its own background, which must be opaque. */
async function contrast(page: Page, selector: string) {
  const [text, back] = await page.evaluate<[string, string]>(
    `(({ color, backgroundColor }) => [color, backgroundColor])(getComputedStyle(document.querySelector("${selector}")))`,
  );
  const light = (colour: string) => {
    const parts = colour.match(/[\d.]+/g)!.map(Number);
    expect(parts, `${colour} is opaque`).toHaveLength(3);
    const [r, g, b] = parts.map((v) =>
      v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [dark, bright] = [light(text), light(back)].sort((a, b) => a - b);
  return (bright! + 0.05) / (dark! + 0.05);
}
const landing = (page: Page) => page.locator(".landing");

describe("the landing page", () => {
  it("offers three ways to start, and neither a search nor the chat", async () => {
    const { page, errors, close } = await site.visit();
    expect(await page.locator(".start a").allTextContents()).toEqual([
      "Try it without signing in",
      "Log in",
      "Sign up",
    ]);
    expect(await landing(page).locator("input, textarea, form").count()).toBe(0);
    const links = await page.evaluate<string[]>(
      "[...document.querySelectorAll('.landing a')].map((a) => a.getAttribute('href') + ' ' + a.textContent)",
    );
    expect(links.filter((link) => /#\/genie|\bchat\b|ask genie/i.test(link))).toEqual([]);
    expect(errors).toEqual([]);
    await close();
  });

  it("lets a guest in after the preferences, and home again through the logo", async () => {
    const { page, errors, close } = await site.visit();
    await page.getByRole("link", { name: "Try it without signing in" }).click();
    await fillProfile(page);
    await page.getByRole("button", { name: "Start eating" }).click();
    await page.locator("#text").waitFor();
    expect(page.url()).toContain("#/genie");
    await page.getByRole("link", { name: "Restaurants" }).click();
    await page.locator("#page-shops").waitFor();
    await page.getByRole("link", { name: "Genie", exact: true }).click();
    await page.locator("#page-genie").waitFor();
    await page.locator(".bar .logo").click();
    await landing(page).waitFor();
    // Someone who is signed in goes back to where they were.
    await page.getByRole("link", { name: "Open app" }).click();
    await page.locator("#text").waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it("signs a new user up, and logs the same user in", async () => {
    const first = await site.visit();
    await first.page.getByRole("link", { name: "Sign up" }).click();
    await first.page.getByLabel("Email").fill("asha@example.com");
    await first.page.getByLabel("Password").fill("a long password");
    await fillProfile(first.page);
    await first.page.getByRole("button", { name: "Create account" }).click();
    await first.page.locator("#text").waitFor();
    await first.close();

    const { page, close } = await site.visit();
    await page.getByRole("link", { name: "Log in" }).click();
    await page.getByLabel("Email").fill("asha@example.com");
    await page.getByLabel("Password").fill("a long password");
    await page.getByRole("button", { name: "Log in" }).click();
    await page.locator("#text").waitFor();
    await close();
  });

  it("names the MCP server's own tools, and gives an address and a token request that work", async () => {
    const { page, close } = await site.visit();
    const shown = await page.locator(".tools-list code").allTextContents();
    const [endpoint, token, connect] = await page.locator(".copyable code").allTextContents();
    const [, address, body] = /^curl -s (\S+) [\s\\]+-d '(.+)'$/.exec(token!)!;
    const answer = await fetch(address!, { method: "POST", body: body! });
    const bearer = ((await answer.json()) as { token: string }).token;
    expect(connect).toContain(` twiggy ${endpoint} `);

    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(endpoint!), {
        requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
      }),
    );
    const { tools } = await client.listTools();
    await client.close();
    expect(shown).toHaveLength(8);
    expect(shown).toEqual(tools.map((t) => t.name));

    const text = await page.locator("#mcp").innerText();
    expect(text).toContain("Order food from any AI assistant.");
    expect(text).toMatch(/Diet, allergens, budget and order confirmation are checked by code on the server/);
    expect(await page.getByRole("link", { name: "MCP setup guide" }).getAttribute("href")).toBe(
      `${SOURCE}/blob/main/docs/MCP.md`,
    );
    await close();
  });

  it("copies the endpoint, and scrolls to the MCP section without leaving the page", async () => {
    const { page, close } = await site.visit({
      ...DESKTOP,
      permissions: ["clipboard-read", "clipboard-write"],
    });
    await page.getByRole("button", { name: "MCP server" }).click();
    await expect.poll(async () => (await page.locator("#mcp").boundingBox())!.y).toBeLessThan(100);
    await page.getByRole("button", { name: "Copy this: Endpoint" }).click();
    await page.getByText("Copied").waitFor();
    expect(await page.evaluate("navigator.clipboard.readText()")).toBe(`${site.url}/mcp`);
    await close();
  });

  it("links to the source code from its footer only", async () => {
    const { page, close } = await site.visit();
    const link = page.locator(`a[href="${SOURCE}"]`);
    expect(await link.count()).toBe(1);
    const inFooter = page.locator(`.landing footer a[href="${SOURCE}"]`);
    expect(await inFooter.getAttribute("target")).toBe("_blank");
    expect(await inFooter.getAttribute("rel")).toBe("noopener noreferrer");
    for (const path of ["try", "login", "signup"]) {
      await page.goto(`${site.url}/#/${path}`);
      await page.locator(".desk").waitFor();
      expect(await link.count(), path).toBe(0);
    }
    await tryOut(page, site.url);
    for (const path of ["genie", "shops", "shops/R001", "orders"]) {
      await page.goto(`${site.url}/#/${path}`);
      await page.locator(".shell .page:visible").waitFor();
      expect(await link.count(), path).toBe(0);
    }
    await page.locator("#cart").waitFor();
    await page.goto(`${site.url}/#/genie`);
    await page.locator("#limits").click();
    await page.locator("dialog").waitFor();
    expect(await link.count(), "profile").toBe(0);
    await close();
  });

  it.each(SIZES)("is readable and fits on %s", async (_, size) => {
    const { page, close } = await site.visit(size);
    const free = page.locator(".free");
    expect(await free.innerText()).toContain("Try it for free");
    // 7 is the strict level, AAA.
    expect(await contrast(page, ".free")).toBeGreaterThan(7);
    expect(await contrast(page, ".start .primary")).toBeGreaterThan(4.5);
    expect(await page.evaluate("document.documentElement.scrollWidth - innerWidth")).toBeLessThanOrEqual(0);

    // Nothing lies over the three actions or the words: the topmost element at each centre is the element itself.
    const covered =
      await page.evaluate(`[...document.querySelectorAll(".start a, .free, .top button, .top .logo")]
      .filter((el) => {
        el.scrollIntoView({ block: "center" });
        const box = el.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return box.x < 0 || box.right > innerWidth || !el.contains(top);
      })
      .map((el) => el.textContent)`);
    expect(covered).toEqual([]);
    const star = (await page.locator(".star").boundingBox())!;
    const last = (await free.boundingBox())!;
    const apart = star.x >= last.x + last.width || star.y >= last.y + last.height;
    expect(apart, "Genie stands beside or below the words").toBe(true);
    await close();
  });
});
