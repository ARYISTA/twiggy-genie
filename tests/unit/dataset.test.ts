import { describe, expect, it } from "vitest";
import { dishRecordSchema } from "../../packages/contracts/src/schemas/dataset.ts";
import { dietSchema } from "../../packages/contracts/src/schemas/profile.ts";

const dish = {
  id: "D0001",
  restaurant_id: "R001",
  name: "Test dish",
  veg_type: "veg",
  jain_friendly: false,
  spice_level: 0,
  allergens: [],
  price: 100,
  prep_minutes: 10,
  rating: 4,
};

describe("dishRecordSchema", () => {
  it("accepts spice level 0, which the dataset uses", () => {
    expect(dishRecordSchema.parse(dish)).toEqual(dish);
  });
  it.each([
    ["missing allergens", { allergens: undefined }],
    ["null allergens", { allergens: null }],
    ["an allergen we do not know", { allergens: ["sesame"] }],
    ["a fractional price", { price: 99.5 }],
    ["an unexpected field", { note: "x" }],
  ])("rejects %s", (_label, change) => {
    expect(dishRecordSchema.safeParse({ ...dish, ...change }).success).toBe(false);
  });
});

it("allows exactly the four diets in the brief", () => {
  expect(dietSchema.options).toEqual(["veg", "jain", "eggetarian", "nonveg"]);
});
