import { expect, it } from "vitest";
import type { MenuResult, SearchResult } from "@twiggy/contracts";
import { dishProblems, type PolicyDish } from "../../packages/commerce/src/policy/policy.ts";
import { Lookups } from "../../packages/genie/src/lookups.ts";

const rice: PolicyDish = {
  name: "Lemon Rice (Regular)",
  vegType: "nonveg",
  jainFriendly: false,
  allergens: ["peanut"],
};
const profiles = [
  ["an allergy that restaurants do not report", { diet: "nonveg", allergens: ["sesame"] }],
  ["an allergen", { diet: "nonveg", allergens: ["peanut"] }],
  ["a diet", { diet: "veg", allergens: [] }],
] as const;

it.each(profiles)("knows why a dish of a menu is blocked by %s", (_, profile) => {
  const problems = dishProblems(rice, profile);
  const lookups = new Lookups("lemon rice");
  lookups.learnMenu({
    restaurant: { delivers_to_you: true },
    dishes: [{ id: "D0001", name: rice.name, allergens: rice.allergens, can_order: false, problems }],
  } as unknown as MenuResult);
  expect(lookups.whyNot("lemon rice")).toBe(problems[0]!.message);
  expect(lookups.whyNot("rice")).toBeNull();
});

it("does not depend on the words of a message", () => {
  const lookups = new Lookups("lemon rice");
  const message = "Any new sentence.";
  lookups.learn({
    blocked: {
      count: 1,
      reasons: [message],
      problems: [{ code: "ALLERGEN_BLOCKED", dish: rice.name, message }],
    },
    restaurants: [],
  } as unknown as SearchResult);
  expect(lookups.whyNot("lemon rice")).toBe(message);
});
