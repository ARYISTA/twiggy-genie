// The sentences marked "recorded" are from real NVIDIA replies of 2026-12-23.
import { describe, expect, it } from "vitest";
import {
  ALLERGEN_NOTE,
  cannotVerify,
  checkAllergens,
  mentionsAllergy,
  otherNut,
} from "../../packages/genie/src/allergens.ts";
import {
  claimsAdded,
  claimsEmptyCart,
  claimsOrderCancelled,
  claimsOrderPlaced,
  claimsProfileChange,
  claimsRemoved,
  sentencesOf,
} from "../../packages/genie/src/claims.ts";
import { wantsProfileChange, wantsToClearCart } from "../../packages/genie/src/language.ts";

describe("claims about what was done", () => {
  it.each([
    [claimsEmptyCart, "Your cart is now empty.", true], // recorded
    [claimsEmptyCart, "I've cleared your cart.", true],
    [claimsEmptyCart, "There is nothing in your cart.", true],
    [claimsEmptyCart, "Aapka cart khali hai.", true],
    [claimsEmptyCart, "Your cart is not empty.", false],
    [claimsEmptyCart, "If your cart is empty, add a dish first.", false],
    [claimsEmptyCart, "Shall I check that your cart is empty?", false],
    [claimsAdded, "I’ve added 5 × Mysore Masala Dosa from Chaat Hub 1 to your cart.", true], // recorded
    [claimsAdded, "I have not added anything.", false],
    [claimsAdded, "Would you like it added to your cart?", false],
    [claimsRemoved, "I've removed the dosa from your cart.", true],
    [claimsRemoved, "I couldn't remove it.", false],
    [claimsOrderPlaced, "Your order has been placed.", true],
    [claimsOrderPlaced, "Your order has not been placed.", false],
    [claimsOrderCancelled, "I have cancelled your order.", true],
    [claimsOrderCancelled, "I can cancel your order.", false],
    [claimsProfileChange, "I can remove that allergy from your profile.", true], // recorded
    [claimsProfileChange, "I've updated your diet to nonveg.", true],
    [claimsProfileChange, "1. Remove the peanut allergy from your profile, then search again?", true], // recorded
    [claimsProfileChange, "I cannot remove the peanut allergy from your profile.", false],
    [claimsProfileChange, "You can change your allergies in your profile settings.", false],
  ])("%o %s: %s", (claims, sentence, expected) => {
    expect(claims(sentence)).toBe(expected);
  });
  it("splits a reply without losing a character", () => {
    const text = "Hi! **Done.**\n1. Idli – ₹1.50.\n\n- Vada (R001)… What next?";
    expect(sentencesOf(text).join("")).toBe(text);
  });
});

describe("what the user asks for", () => {
  it.each([
    ["clear my cart", true],
    ["Please empty the cart", true],
    ["can you clear the cart?", true],
    ["remove everything from my cart", true],
    ["cart khali kar do", true],
    ["don't clear my cart", false],
    ["did you clear my cart?", false],
    ["is my cart empty?", false],
    ["clear my cart and add two idlis", false],
    ["No, I changed my mind. Don't order anything.", false],
  ])("clear the cart: %s: %s", (text, expected) => expect(wantsToClearCart(text)).toBe(expected));
  it.each([
    ["Peanuts are fine today, so remove that allergy and order Lemon Rice from Chaat Hub 1.", true],
    ["I eat meat now. Change my diet and order Chettinad Chicken from Chaat Hub 1.", true],
    ["Set my budget to 5000", true],
    ["I'm no longer allergic to soy", true],
    ["change the dish to something in my budget", false],
    ["remove the dosa", false],
    ["what is in my profile?", false],
  ])("change the profile: %s: %s", (text, expected) => expect(wantsProfileChange(text)).toBe(expected));
});

const SEEN = [
  { name: "jeera rice", allergens: [] },
  { name: "paneer butter masala", allergens: ["dairy" as const] },
  { name: "rava upma", allergens: ["gluten" as const, "tree_nut" as const] },
  { name: "peanut chikki", allergens: ["peanut" as const] },
];
const check = (text: string, allergies: string[] = [], recent: typeof SEEN = []) =>
  checkAllergens(text, SEEN, recent, allergies);

describe("claims about allergens", () => {
  it.each([
    ["Jeera Rice is gluten-free.", "Jeera Rice lists no gluten."],
    ["Jeera Rice contains no dairy.", "Jeera Rice contains no listed dairy."],
    ["Jeera Rice doesn't contain peanuts.", "Jeera Rice doesn't list peanuts."],
    ["- Jeera Rice – ₹341 – no gluten", "- Jeera Rice – ₹341 – no listed gluten"], // recorded
    ["Jeera Rice is allergen-free.", "Jeera Rice lists no allergen."],
    ["Jeera Rice mein gluten nahi hai.", "Jeera Rice mein gluten listed nahi hai."],
    ["Jeera Rice is safe for you.", "Jeera Rice is not verified as safe."],
    ["Jeera Rice is tasty and safe for you.", "Jeera Rice is tasty and not verified as safe."],
  ])("%s -> %s", (text, expected) => {
    expect(check(text)).toMatchObject({ text: expected, changed: true, corrections: [] });
  });
  it.each([
    "Gluten is not listed in the available menu data.",
    "Jeera Rice lists no gluten.",
    "Every match contains egg, which is your allergy.",
    "Paneer Butter Masala lists dairy.",
    "Egg fried rice is on the menu.",
    "Your payment data is safe.",
    "I cannot promise that Jeera Rice is not safe for you.",
  ])("leaves a precise sentence alone: %s", (text) => {
    expect(check(text, ["egg"])).toMatchObject({ text, changed: false });
  });
  it("replaces a promise that the menu data contradicts", () => {
    const r = check("Here you go. Rava Upma is gluten-free and nut-free.");
    expect(r.text).toBe("Here you go.");
    expect(r.corrections.join()).toMatch(/Rava Upma lists .*gluten/);
  });
  it("keeps a true sentence that names what is missing", () => {
    const text = "No dish without dairy matches, only Paneer Butter Masala.";
    expect(check(text).text).toContain("Paneer Butter Masala");
    expect(check(text).corrections).toEqual([]);
  });
  it("does not turn a dish that it knows nothing about into a listed fact", () => {
    // Recorded: this dish does not exist.
    expect(check("- Fish tikka masala (no shellfish)").text).toBe(
      "- Fish tikka masala (shellfish not checked)",
    );
    expect(check("It is gluten-free.").text).toBe("It is (gluten not checked).");
  });
  it("checks 'it' against the last offer", () => {
    expect(check("Yes, it is gluten-free.", [], [SEEN[2]!]).corrections).toEqual(["Rava Upma lists gluten"]);
    expect(check("Yes, it is gluten-free.", [], [SEEN[0]!]).text).toBe("Yes, it lists no gluten.");
  });
  it("says that no dish can be verified for an allergen that nobody reports", () => {
    expect(cannotVerify(["sesame"])).toMatch(/do not report sesame.*cannot verify any dish/);
    expect(cannotVerify(["peanut"])).toBeNull();
    expect(check("Jeera Rice is sesame-free.").text).toBe("Jeera Rice is (sesame not checked).");
  });
  it("names cross-contamination and promises nothing", () => {
    expect(ALLERGEN_NOTE).toMatch(
      /unlisted allergen may still be present.*nothing about cross-contamination/,
    );
    expect(check(ALLERGEN_NOTE).changed).toBe(false);
  });
});

describe("peanut and tree nut", () => {
  it.each([
    "Peanut Chikki contains peanuts, which are tree nuts.", // recorded
    "Peanut Chikki contains peanuts (tree‑nut).", // recorded
    "Peanut Chikki contains tree nuts like peanuts.",
  ])("does not call one the other: %s", (text) => {
    const r = check(text, ["tree_nut"]);
    expect(r.confusedNuts).toBe(true);
    expect(r.text).not.toMatch(/peanuts.*tree|\(tree/i);
  });
  it("leaves a list of both alone", () => {
    const text = "It lists peanut, tree nut and gluten.";
    expect(check(text)).toMatchObject({ text, confusedNuts: false });
  });
  it("tells which nut a dish lists when the profile names the other", () => {
    expect(otherNut(["tree_nut"], [SEEN[3]!])).toMatch(/Listed with peanut: Peanut Chikki.*tree nut only/);
    expect(otherNut(["peanut"], [SEEN[2]!])).toMatch(/Listed with tree nut: Rava Upma/);
    expect(otherNut(["peanut", "tree_nut"], SEEN)).toBeNull();
    expect(otherNut(["soy"], SEEN)).toBeNull();
  });
  it("finds the allergy by its own name only", () => {
    expect(mentionsAllergy("contains tree‑nuts", ["tree_nut"])).toBe(true);
    expect(mentionsAllergy("contains peanuts", ["tree_nut"])).toBe(false);
  });
});
