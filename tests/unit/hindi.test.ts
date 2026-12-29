import { describe, expect, it } from "vitest";
import {
  agreesToReplace,
  foodsToAvoid,
  isConsent,
  languageFor,
  languageOf,
  LINES,
  promisesSafety,
  readable,
  spendingLimit,
  toRoman,
  wantsToCancel,
  wantsToClearCart,
  wantsToRemove,
} from "../../packages/genie/src/index.ts";
import { claimsEmptyCart, claimsOrderPlaced } from "../../packages/genie/src/claims.ts";
import { requestedDishes } from "../../packages/genie/src/requested.ts";

describe("Hindi in English letters", () => {
  it.each([
    ["मुझे दो मसाला डोसा कार्ट में ऐड कर दो", "mujhe do masala dosa cart mein add kar do"],
    // Real speech changes language and script inside one sentence.
    ["मुझे two masala dosa चाहिए, but less spicy", "mujhe two masala dosa chahiye, but less spicy"],
    ["हैदराबादी चिकन बिरयानी और गुलाब जामुन", "hyderabadi chicken biryani aur gulab jamun"],
    ["₹२५० तक बिरयानी।", "₹250 tak biryani."],
    // Words that are in no list follow the letters.
    ["निकाल बदल बदलो खिलाओ", "nikal badal badlo khilao"],
    ["", ""],
  ])("%j", (hindi, roman) => expect(toRoman(hindi)).toBe(roman));

  it("leaves English letters alone", () => {
    const text = "Café, “2 × Dosa” for ₹300 — ok?";
    expect(toRoman(text)).toBe(text);
  });

  it.each([
    ["teen sau rupaye ke andar", "300 rupaye ke andar"],
    ["तीन सौ पचास रुपये", "350 rupaye"],
    ["डेढ़ सौ", "150"],
    ["साढ़े तीन सौ", "350"],
    ["ek hazaar do sau pachas", "1250"],
    ["under three hundred and fifty rupees", "under 350 rupees"],
    ["two thousand five hundred", "2500"],
    // "Do" is two and also give.
    ["do dosa do", "do dosa do"],
    ["one dosa and two idli", "one dosa and two idli"],
  ])("reads the amount in %j", (said, read) => expect(readable(said)).toBe(read));
});

describe("The checks understand Hindi", () => {
  it.each([
    ["तीन सौ रुपये के अंदर कुछ स्पाइसी दिखाओ", 300],
    ["kuch teekha dikhao teen sau rupaye se kam", 300],
    ["500 tak ka khana", 500],
    ["show me something spicy under three hundred rupees", 300],
    ["teen dosa aur do idli", null],
  ])("limit in %j", (text, limit) => expect(spendingLimit(readable(text))).toBe(limit));

  it.each([
    ["मुझे मूंगफली से एलर्जी है", ["peanut"]],
    ["mujhe peanut aur doodh se allergy hai", ["peanut", "milk"]],
    ["बिना अंडे के केक", ["egg"]],
    ["egg nahi chahiye", ["egg"]],
    ["मैं मूंगफली नहीं खा सकता", ["peanut"]],
    ["मुझे सभी तरह के नट्स से एलर्जी है", ["nuts"]],
    ["mujhe kisi bhi nuts se bahut allergy hai", ["nuts"]],
    ["main doodh nahi le sakta", ["milk"]],
    ["mujhe peanut wali cheezon se allergy hai", ["peanut"]],
    ["mujhe allergy hai anda se", ["egg"]],
    ["peanut chikki de do", []],
  ])("foods to avoid in %j", (text, foods) => expect(foodsToAvoid(readable(text))).toEqual(foods));

  it("finds the dish, a removal, a cancellation and an empty cart", () => {
    expect(requestedDishes(readable("एक मैसूर मसाला डोसा दो"), ["masala dosa", "mysore masala dosa"])).toEqual([
      "mysore masala dosa",
    ]);
    for (const text of ["इसे हटा दो", "निकाल दो", "बदल दो"]) expect(wantsToRemove(readable(text))).toBe(true);
    for (const text of ["ऑर्डर कैंसिल करो", "ऑर्डर रद्द करो"]) expect(wantsToCancel(readable(text))).toBe(true);
    expect(wantsToClearCart(readable("कार्ट खाली कर दो"))).toBe(true);
  });

  it("does not take unclear Hindi as a yes", () => {
    for (const text of ["हाँ", "हाँ जी", "haan ji"]) expect(isConsent(text)).toBe(true);
    for (const text of ["हाँ लेकिन दो", "हम्म", "नहीं", "मत करो", "हाँ?", "shayad haan"]) {
      expect(isConsent(text)).toBe(false);
      expect(agreesToReplace(text)).toBe(false);
    }
  });

  it("checks Genie's own claims in Hindi", () => {
    expect(claimsOrderPlaced("आपका ऑर्डर प्लेस हो गया है।")).toBe(true);
    expect(claimsEmptyCart("आपका कार्ट खाली है।")).toBe(true);
    for (const s of [
      "Isme peanut nahi hai.",
      "इसमें मूंगफली नहीं है।",
      "Yeh aapke liye bilkul safe hai.",
      "Yeh bina egg ke banta hai.",
    ])
      expect(promisesSafety(s), s).toBe(true);
    for (const s of ["Isme peanut listed nahi hai.", "Kya yeh safe hai?", "Aapko peanut se allergy hai."])
      expect(promisesSafety(s), s).toBe(false);
  });
});

describe("The language of the answer", () => {
  it.each([
    ["Show me something spicy", "english"],
    ["order a mysore masala dosa", "english"],
    ["mujhe kuch spicy chahiye", "hinglish"],
    ["Ek masala dosa add kar do", "hinglish"],
    ["मुझे कुछ तीखा खाना है", "hindi"],
    ["मुझे two masala dosa add kar do", "hinglish"],
    ["masala dosa order kar do", "hinglish"],
    ["yes", null],
    ["masala dosa", null],
  ])("%j is %s", (text, language) => expect(languageOf(text)).toBe(language));

  it("keeps the language through a short answer, and changes with the user", () => {
    expect(languageFor("2", ["mujhe dosa chahiye"])).toBe("hinglish");
    expect(languageFor("yes", ["mujhe dosa chahiye", "show me the cart please"])).toBe("english");
    expect(languageFor("yes", [])).toBe("english");
  });

  it("always names a word that the server accepts as a yes", () => {
    for (const text of Object.values(LINES.shallIPlace)) {
      const words = [...text.matchAll(/\*\*(.+?)\*\*/g)].map((m) => m[1]!);
      expect(words.length).toBeGreaterThan(0);
      for (const word of words) expect(isConsent(word)).toBe(true);
    }
  });
});
