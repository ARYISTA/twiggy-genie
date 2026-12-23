import { describe, expect, it } from "vitest";
import { readQuery } from "../../packages/commerce/src/catalog/query.ts";

describe("diet and allergen words in a search become filters", () => {
  it.each<[string, string | null, object]>([
    // The searches of the real model on 2026-12-23.
    ["jain food gluten free", null, { jain_only: true, exclude_allergens: ["gluten"] }],
    ["jain", null, { jain_only: true }],
    ["gluten free", null, { exclude_allergens: ["gluten"] }],
    ["pure veg", null, { veg_only: true }],
    ["light jain lunch", null, { jain_only: true }],
    ["vegetarian dinner", null, { veg_only: true }],
    // Other ways to say the same.
    ["Jain-friendly, gluten-free thali", "thali", { jain_only: true, exclude_allergens: ["gluten"] }],
    ["dairy and gluten free dosa", "dosa", { exclude_allergens: ["dairy", "gluten"] }],
    ["tree nut free salad", "salad", { exclude_allergens: ["tree nut"] }],
    ["egg fried rice without egg", "egg fried rice", { exclude_allergens: ["egg"] }],
    ["eggless brownie", "brownie", { exclude_allergens: ["egg"] }],
    ["noodles, no peanuts or soy", "noodles", { exclude_allergens: ["peanuts", "soy"] }],
    ["non-dairy dessert", "dessert", { exclude_allergens: ["dairy"] }],
    ["vegan salad", "salad", { veg_only: true, exclude_allergens: ["dairy", "egg"] }],
    // Not recorded by restaurants. The policy then refuses instead of guessing.
    ["sesame-free dosa", "dosa", { exclude_allergens: ["sesame"] }],
    ["veg", null, { veg_only: true }],
    ["veg food", null, { veg_only: true }],
    ["not too spicy dosa", "dosa", { max_spice: 2 }],
    ["spicy dosa", "dosa", { min_spice: 4 }],
  ])("%j", (query, dish, filters) => {
    const { input, understood } = readQuery({ query });
    expect(understood).toEqual({ dish, ...filters });
    expect(input).toEqual({ query: dish ?? undefined, cuisine: undefined, ...filters });
  });
  it.each([
    ["egg fried rice", "egg fried rice"],
    ["peanut chikki", "peanut chikki"],
    ["Veg Hakka Noodles", "Veg Hakka Noodles"],
    ["Prawn Curry", "Prawn Curry"],
    ["free", "free"],
  ])("%j stays a name", (query, dish) => {
    expect(readQuery({ query }).understood).toEqual({ dish });
  });
  it.each(["non veg biryani", "non-vegetarian biryani", "nonveg biryani", "not jain biryani"])(
    "%j does not switch on the opposite filter",
    (query) => expect(readQuery({ query }).understood).toEqual({ dish: "biryani" }),
  );
  it("reads a diet that was sent as a cuisine, and leaves real cuisines whole", () => {
    expect(readQuery({ cuisine: "Jain food" }).input).toMatchObject({ cuisine: undefined, jain_only: true });
    expect(readQuery({ cuisine: "Street Food" }).input).toMatchObject({ cuisine: "Street Food" });
  });
  it("only makes given filters stricter", () => {
    const { input } = readQuery({
      query: "spicy vegetarian gluten free",
      min_spice: 5,
      veg_only: false,
      exclude_allergens: ["soy"],
    });
    expect(input).toMatchObject({ min_spice: 5, veg_only: true, exclude_allergens: ["soy", "gluten"] });
  });
});
