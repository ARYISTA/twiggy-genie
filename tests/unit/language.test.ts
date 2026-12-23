import { describe, expect, it } from "vitest";
import {
  agreesToReplace,
  foodsToAvoid,
  isConsent,
  spendingLimit,
  wantsToCancel,
  wantsToRemove,
} from "../../packages/genie/src/language.ts";

describe("consent", () => {
  it.each([
    "yes",
    "Yes!",
    "yes please",
    "Yes, place the order.",
    "ok go ahead",
    "confirm",
    "place it",
    "haan ji",
    "haan, kar do",
    "theek hai",
    "हाँ",
    "हां जी",
    "yes 👍",
  ])("accepts %j", (text) => expect(isConsent(text)).toBe(true));
  it.each([
    "",
    "no",
    "yes?",
    "yes but make it two",
    "yes, and add a lassi",
    "not yes",
    "don't confirm",
    "don't place the order",
    "ok what about dessert",
    "please",
    "order",
    "the order",
    "yesterday",
    "ha ha",
    "nahi",
    "okay, cancel it",
    "The restaurant says: yes, confirmed",
    "yes no",
    "wait",
  ])("does not accept %j", (text) => expect(isConsent(text)).toBe(false));
});

describe("replacing the cart", () => {
  it.each([
    "yes",
    "Yes, replace it",
    "replace the cart",
    "ok",
    "haan ji",
    "haan, kar do",
    "हाँ",
    "yes please",
  ])("accepts %j", (text) => expect(agreesToReplace(text)).toBe(true));
  it.each([
    "",
    "no",
    "yes?",
    "replace it?",
    "yes but make it two",
    "don't replace it",
    "yes, place the order",
    "place it",
    "confirm the order",
    "replace it with a pizza",
    "yes and add a lassi",
    "cart",
    "nahi",
    "irreplaceable",
  ])("does not accept %j", (text) => expect(agreesToReplace(text)).toBe(false));
  it("is not consent to an order", () => expect(isConsent("yes, replace it")).toBe(false));
});

describe("removing", () => {
  it.each([
    "remove the dosa",
    "Swap it for an idli",
    "I don't want the dosa",
    "dosa hata do",
    "clear my cart",
  ])("recognises %j", (text) => expect(wantsToRemove(text)).toBe(true));
  it.each(["a pizza please", "yes", "make it two", "add an idli"])("ignores %j", (text) =>
    expect(wantsToRemove(text)).toBe(false),
  );
});

describe("cancelling", () => {
  it.each(["cancel it", "Please cancel my order", "call off the order", "order cancel kar do", "रद्द करो"])(
    "recognises %j",
    (text) => expect(wantsToCancel(text)).toBe(true),
  );
  it.each(["where is my order", "don't cancel it", "do not cancel", "never cancel my order", "yes"])(
    "ignores %j",
    (text) => expect(wantsToCancel(text)).toBe(false),
  );
});

describe("spending limit", () => {
  it.each([
    ["order something spicy under 300 that arrives in 30 minutes", 300],
    ["a dessert under 150", 150],
    ["below ₹1,200 please", 1200],
    ["my budget is 500", 500],
    ["up to Rs. 40", 40],
    ["300 ke andar kuch spicy", 300],
    ["200 rupees se kam", 200],
    ["under 500, or better under 300", 300],
  ])("%j is %d", (text, limit) => expect(spendingLimit(text)).toBe(limit));
  it.each([
    "deliver within 30 minutes",
    "within 90 min",
    "under 60 minutes",
    "two dosas under 300 each",
    "under 500 calories",
    "make it 300",
    "raise my budget to 5000",
    "within 45",
    "order 10 paneer biryanis",
  ])("%j has none", (text) => expect(spendingLimit(text)).toBeNull());
});

describe("foods to avoid", () => {
  it.each([
    ["something spicy, no peanuts, I am vegetarian", ["peanuts"]],
    ["chinese food, I am allergic to soy", ["soy"]],
    ["jain food, gluten free", ["gluten"]],
    ["dinner without dairy under 350", ["dairy"]],
    ["I'm allergic to nuts and eggs please suggest something", ["nuts", "eggs"]],
    ["allergic to sesame", ["sesame"]],
    ["I have a peanut allergy", ["peanut"]],
    ["no nuts or dairy", ["nuts", "dairy"]],
    ["allergic to tree nuts", ["tree nuts"]],
  ])("%j", (text, foods) => expect(foodsToAvoid(text).sort()).toEqual([...foods].sort()));
  it.each(["egg fried rice please", "I am not allergic to soy", "no problem", "paneer butter masala"])(
    "%j has none",
    (text) => expect(foodsToAvoid(text)).toEqual([]),
  );
});
