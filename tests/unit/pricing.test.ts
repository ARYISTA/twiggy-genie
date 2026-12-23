import { describe, expect, it } from "vitest";
import {
  budgetProblem,
  needsAdditionalConfirmation,
  totalOf,
} from "../../packages/commerce/src/pricing/pricing.ts";

const line = (dishId: string, priceRupees: number, quantity: number) => ({
  dishId,
  name: dishId,
  priceRupees,
  quantity,
});
const menu = [
  { id: "A", name: "A", priceRupees: 200, rating: 4 },
  { id: "B", name: "B", priceRupees: 90, rating: 3 },
  { id: "C", name: "C", priceRupees: 100, rating: 4.5 },
  { id: "D", name: "D", priceRupees: 101, rating: 5 },
];

it("adds no fee or tax", () => expect(totalOf([line("A", 200, 2), line("B", 90, 1)])).toBe(490));

it("asks again only above ₹2,000", () => {
  expect([1999, 2000, 2001].map(needsAdditionalConfirmation)).toEqual([false, false, true]);
});

describe("budgetProblem", () => {
  it("allows a total equal to the budget, and any total without one", () => {
    expect(budgetProblem([line("A", 200, 2)], menu, 400)).toBeNull();
    expect(budgetProblem([line("A", 200, 20)], menu, null)).toBeNull();
  });
  it("explains the excess and offers quantities and dishes that fit", () => {
    const problem = budgetProblem([line("A", 200, 2)], menu, 200);
    expect(problem).toMatchObject({
      code: "OVER_BUDGET",
      message: "The total is ₹400, which is ₹200 over the ₹200 budget in your profile.",
    });
    expect(problem?.details?.alternatives).toEqual({
      quantities: [{ dish_id: "A", name: "A", quantity: 1 }],
      swaps: [
        { replace_dish_id: "A", dish_id: "C", name: "C", price: 100 },
        { replace_dish_id: "A", dish_id: "B", name: "B", price: 90 },
      ],
    });
  });
  it("lets a request tighten the budget but never raise it", () => {
    expect(budgetProblem([line("A", 200, 1)], menu, 500, 150)?.details).toMatchObject({
      limit: 150,
      limit_source: "request",
    });
    expect(budgetProblem([line("A", 200, 3)], menu, 500, 9999)?.details).toMatchObject({
      limit: 500,
      limit_source: "profile",
    });
  });
  it("still reports the ₹2,000 rule when over budget", () => {
    expect(budgetProblem([line("A", 200, 11)], menu, 400)?.details).toMatchObject({
      needs_additional_confirmation: true,
    });
  });
});
