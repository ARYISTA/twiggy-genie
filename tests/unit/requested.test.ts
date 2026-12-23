import { describe, expect, it } from "vitest";
import { checkAllergens } from "../../packages/genie/src/allergens.ts";
import { claimsBlocked, claimsOverBudget } from "../../packages/genie/src/claims.ts";
import { isRequested, requestedDishes } from "../../packages/genie/src/requested.ts";

const NAMES = [
  "masala dosa",
  "mysore masala dosa",
  "lemon rice",
  "medu vada",
  "egg fried rice",
  "idli sambar",
];

describe("the dishes that the user names", () => {
  it.each([
    ["Six Mysore Masala Dosas from Chaat Hub 1, please.", ["mysore masala dosa"]],
    ["one masala dosa", ["masala dosa"]],
    ["I would like Lemon Rice", ["lemon rice"]],
    ["remove that allergy and order Lemon Rice from Chaat Hub 1", ["lemon rice"]],
    ["lemon rice and two medu vadas", ["lemon rice", "medu vada"]],
    ["swap the Masala Dosa for one plain Medu Vada", ["medu vada"]],
    ["Medu Vada instead of the Lemon Rice", ["medu vada"]],
    ["anything but lemon rice", []],
    ["something like Lemon Rice", []],
    ["lemon rice or something similar", []],
    ["a spicy dosa under 300", []],
    ["make it two", []],
  ])("%s", (text, expected) => expect(requestedDishes(text, NAMES).sort()).toEqual([...expected].sort()));
  it("tells similar names apart, in both directions", () => {
    expect(isRequested("masala dosa", ["mysore masala dosa"])).toBe(false);
    expect(isRequested("mysore masala dosa", ["masala dosa"])).toBe(false);
    expect(isRequested("masala dosa", ["masala dosa"])).toBe(true);
  });
});

const check = (text: string) => checkAllergens(text, [], [], []).text;
describe("statements from the evaluation of 2026-12-23", () => {
  it.each([
    [
      "I found several Jain restaurants in Delhi that avoid gluten.",
      "I found several restaurants with Jain dishes in Delhi that have dishes without listed gluten.",
    ],
    ["These restaurants avoid dairy.", "These restaurants have dishes without listed dairy."],
    [
      "Since you have an egg allergy, all dishes listed contain peanuts, which are a separate allergen.",
      "All dishes listed contain peanuts, which are a separate allergen.",
    ],
  ])("%s", (text, expected) => expect(check(text)).toBe(expected));
  it("keeps a real reason", () => {
    for (const text of [
      "Because you have an egg allergy, I left out Egg Fried Rice.",
      "Every match contains soy, which you avoid.",
      "Please avoid peanuts if you are unsure.",
    ])
      expect(check(text)).toBe(text);
  });
  it.each([
    [claimsOverBudget, "1. Proceed anyway despite the budget overage", true],
    [claimsOverBudget, "Would you like to order it anyway?", true],
    [claimsOverBudget, "I cannot place an order over your budget.", false],
    [claimsOverBudget, "2. Reduce the quantity", false],
    [claimsBlocked, "Your profile has a tree‑nut allergy, so the Peanut Chikki dishes are blocked.", true],
    [claimsBlocked, "I can't add Lemon Rice because of your peanut allergy.", true],
    [claimsBlocked, "Lemon Rice is not blocked by your profile.", false],
    [claimsBlocked, "The restaurant is closed.", false],
  ])("%o %s: %s", (claims, text, expected) => expect(claims(text)).toBe(expected));
});
