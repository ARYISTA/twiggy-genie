import { describe, expect, it } from "vitest";
import type { Diet, KnownAllergen, VegType } from "@twiggy/contracts";
import { dishProblems, resolveAllergens } from "../../packages/commerce/src/policy/policy.ts";

const dish = (vegType: VegType, jainFriendly = false, allergens: KnownAllergen[] = []) => ({
  name: "Dish",
  vegType,
  jainFriendly,
  allergens,
});
const codes = (d: ReturnType<typeof dish>, diet: Diet, allergens: string[] = []) =>
  dishProblems(d, { diet, allergens }).map((p) => p.code);

describe("diet", () => {
  const veg = dish("veg");
  const jain = dish("veg", true);
  const egg = dish("egg");
  const meat = dish("nonveg");
  it.each<[Diet, boolean[]]>([
    // plain veg, Jain-friendly veg, egg, non-veg
    ["veg", [true, true, false, false]],
    ["jain", [false, true, false, false]],
    ["eggetarian", [true, true, true, false]],
    ["nonveg", [true, true, true, true]],
  ])("%s", (diet, allowed) => {
    expect([veg, jain, egg, meat].map((d) => codes(d, diet).length === 0)).toEqual(allowed);
  });
  it("does not trust jain_friendly on a dish that is not vegetarian", () => {
    expect(codes(dish("egg", true), "jain")).toEqual(["DIET_BLOCKED"]);
  });
});

describe("allergens", () => {
  it("blocks a listed allergen for every diet", () => {
    expect(codes(dish("veg", true, ["peanut", "dairy"]), "nonveg", ["peanut"])).toEqual(["ALLERGEN_BLOCKED"]);
  });
  it("reports diet and allergen problems together", () => {
    expect(codes(dish("nonveg", false, ["shellfish"]), "veg", ["shellfish"])).toEqual([
      "DIET_BLOCKED",
      "ALLERGEN_BLOCKED",
    ]);
  });
  it.each<[string, KnownAllergen[]]>([
    ["Peanuts", ["peanut"]],
    ["tree nuts", ["tree_nut"]],
    ["Tree-Nut", ["tree_nut"]],
    ["nuts", ["peanut", "tree_nut"]],
    ["milk", ["dairy"]],
    [" EGGS ", ["egg"]],
    ["shellfish", ["shellfish"]],
    ["cashews", ["tree_nut"]],
  ])("understands %j", (declared, expected) => {
    expect(resolveAllergens([declared])).toEqual({ known: new Set(expected), unverifiable: [] });
  });
  it.each(["fish", "sesame", "mustard", "constructor", "__proto__"])(
    "refuses every dish when %j cannot be verified",
    (allergy) => {
      expect(codes(dish("veg", true), "veg", [allergy])).toEqual(["ALLERGEN_UNVERIFIABLE"]);
    },
  );
});
