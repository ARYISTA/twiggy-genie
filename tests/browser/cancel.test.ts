import { afterAll, beforeAll, expect, it } from "vitest";
import type { FakeStep } from "../../packages/genie/src/index.ts";
import { openSite, type Site, tryOut } from "./site.ts";

let site: Site;
beforeAll(async () => {
  site = await openSite();
});
afterAll(() => site?.close());

const cancel: FakeStep = (r) => {
  const last = r.messages.findLast((m) => m.role === "tool")!;
  const { order_id } = last.result as { order_id: string };
  return { calls: [{ name: "cancel_order", arguments: { order_id } }] };
};

it("cancels an order with a button, also after a reload", async () => {
  const { page, errors, close } = await site.visit();
  await tryOut(page, site.url);
  site.script([
    {
      calls: [
        { name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } },
        { name: "preview_order" },
      ],
    },
    { calls: [{ name: "track_order" }] },
    cancel,
  ]);
  await page.locator("#text").fill("a dosa");
  await page.locator("#send").click();
  await page.getByRole("button", { name: "Yes, place this order" }).click();
  await page.getByRole("button", { name: "Track this order" }).waitFor();
  await page.locator("#text").fill("cancel my order");
  await page.locator("#send").click();
  await page.getByRole("button", { name: "Keep my order" }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "Yes, cancel the order" }).click();
  await page.getByText(/^Your order from .+ is cancelled\.$/).waitFor();
  expect(await page.getByRole("button", { name: "Yes, cancel the order" }).count()).toBe(0);
  expect(errors).toEqual([]);
  await close();
});
