import { describe, expect, it } from "vitest";
import {
  agreesToReplace,
  isPick,
  isVague,
  lineToSwap,
  minutesLimit,
  namedRestaurant,
  onlyChangesQuantity,
  statesQuantity,
  wantsSpicy,
  wantsToSwap,
  agreesToCancel,
  allergyAnswer,
  deniesAllergy,
  foodsToAvoid,
  mentionsUnclearAllergy,
  isConsent,
  spendingLimit,
  wantsToCancel,
  wantsToClearCart,
  wantsToRemove,
} from "../../packages/genie/src/language.ts";
import { readable } from "../../packages/genie/src/roman.js";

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
    "ok 👍🏽",
    "yes ✔️",
    "haan 🙏",
    "yes :)",
    "“Yes”…",
    "**yes**",
    "yess",
    "yesss!",
    "han ji",
    "go for it",
    "yes, go for it",
    "हाँ, ऑर्डर कर दो",
    "हाँ।",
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
    "han",
    "👍",
  ])("does not accept %j", (text) => expect(isConsent(text)).toBe(false));
  it.each([
    "ok 👎",
    "ok 👎🏽",
    "yes ❌",
    "yes 🙅",
    "yes 🙅‍♀️",
    "yes 👍👎",
    "ok 🤔",
    "ok 😡",
    "yes 🚫",
    "ok :(",
    "ok :-(",
    "ok :/",
    "yes ✗",
    "yes ≠",
    "yes\u0000",
  ])("%j agrees to nothing", (text) => {
    for (const agrees of [isConsent, agreesToReplace, agreesToCancel]) expect(agrees(text)).toBe(false);
  });
  it.each(["yess 👍", "go for it", "han ji", "हाँ 🙏"])("%j agrees to every question", (text) => {
    for (const agrees of [isConsent, agreesToReplace, agreesToCancel]) expect(agrees(text)).toBe(true);
  });
  it("does not take a yes to an order for a yes to a new cart", () =>
    expect(agreesToReplace("हाँ, ऑर्डर कर दो")).toBe(false));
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
  it.each(["how do I cancel?", "cancel kar do na", "I want my order cancelled"])(
    "recognises %j too",
    (text) => expect(wantsToCancel(text)).toBe(true),
  );
  it.each([
    "where is my order",
    "don't cancel it",
    "don’t cancel it",
    "do not cancel",
    "never cancel my order",
    "yes",
    "why did you cancel my order?",
    "did you cancel it?",
    "why was it cancelled",
    "cancel the naan from my cart",
    "cart se naan cancel karo",
    "cancel nahi karna",
    "cancel mat karo",
    "cancel na karo",
  ])("ignores %j", (text) => expect(wantsToCancel(text)).toBe(false));
  it.each(["yes", "yes, cancel it", "cancel my order", "haan cancel kar do", "हाँ कैंसिल कर दो", "ok"])(
    "%j agrees",
    (text) => expect(agreesToCancel(text)).toBe(true),
  );
  it.each([
    "cancel",
    "no",
    "no, keep my order",
    "yes?",
    "yes but later",
    "cancel nahi karna",
    "don't cancel it",
  ])("%j does not agree", (text) => expect(agreesToCancel(text)).toBe(false));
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
    ["I can’t eat peanuts", ["peanuts"]],
    ["I don’t eat eggs", ["eggs"]],
    ["I cannot have peanuts", ["peanuts"]],
    ["I can not eat any nuts", ["nuts"]],
    ["I can't have anything with milk", ["milk"]],
    ["I am allergic to any kind of nuts", ["nuts"]],
    ["allergic to all nuts", ["nuts"]],
    ["allergic to the peanuts", ["peanuts"]],
    ["allergic to some nuts", ["nuts"]],
    ["allergic to both peanuts and eggs", ["peanuts", "eggs"]],
    ["allergic to anything with sesame", ["sesame"]],
    ["allergic to the following: soy, eggs", ["soy", "eggs"]],
    ["no nuts or any kind of dairy", ["nuts", "dairy"]],
    ["I can't have the milk or the eggs", ["milk", "eggs"]],
    ["I have nut allergies", ["nut"]],
    ["I have a peanut and egg allergy", ["peanut", "egg"]],
    ["my allergies: peanuts, soy", ["peanuts", "soy"]],
  ])("%j", (text, foods) => expect(foodsToAvoid(text).sort()).toEqual([...foods].sort()));
  it.each([
    "egg fried rice please",
    "I am not allergic to soy",
    "no problem",
    "paneer butter masala",
    "no the milk is fine",
    "do you not have milk tea",
    "I am allergic to everything",
    "is there anything I'm allergic to in this?",
  ])("%j has none", (text) => expect(foodsToAvoid(text)).toEqual([]));
});

describe("an allergy without a food that is understood", () => {
  it.each([
    "I have an allergy",
    "a dosa, I’m allergic to that",
    "I have a til allergy",
    "til se allergy hai",
  ])("asks about %j", (text) => {
    expect(mentionsUnclearAllergy(text, false)).toBe(true);
    expect(mentionsUnclearAllergy(text, true)).toBe(true);
  });
  it.each([
    "I have no allergies",
    "I don’t have any food allergies",
    "I'm not allergic to anything",
    "mujhe koi allergy nahi hai",
    "show me the allergy information",
    "a dosa please",
    "which allergens does it list?",
    "I am allergic to nuts",
  ])("does not ask about %j", (text) => expect(mentionsUnclearAllergy(text, false)).toBe(false));
  it.each(["remember my allergies", "remove that allergy", "is there anything I'm allergic to in this?"])(
    "%j means the allergies that are already known",
    (text) => expect(mentionsUnclearAllergy(text, true)).toBe(false),
  );
  it.each([
    ["peanuts", ["peanuts"]],
    ["It’s all kinds of nuts", ["nuts"]],
    ["to peanuts, eggs and sesame", ["peanuts", "eggs", "sesame"]],
    ["til se", ["til"]],
    ["sesame seeds please", ["sesame seeds"]],
    ["peanuts. show me a dosa", ["peanuts"]],
    ["yes", []],
    ["not sure", []],
    ["no allergies", []],
    ["show me dosa", []],
  ])("reads the answer %j", (text, foods) => expect(allergyAnswer(text, false)).toEqual(foods));
  it("does not take a dish for an allergy", () => expect(allergyAnswer("masala dosa", true)).toEqual([]));
  it.each(["none", "No", "no allergies", "never mind", "koi nahi"])("%j says there is none", (text) =>
    expect(deniesAllergy(text)).toBe(true),
  );
  it.each(["no idea", "yes", "not sure", "nahi pata"])("%j does not", (text) =>
    expect(deniesAllergy(text)).toBe(false),
  );
});

describe("vague requests", () => {
  it.each(["something nice", "Something nice?", "I am hungry", "get me some food", "kuch accha khana hai"])(
    "%j is vague",
    (text) => expect(isVague(text)).toBe(true),
  );
  it.each([
    "something spicy",
    "get me a light jain lunch",
    "something under 300",
    "chinese food",
    "a dessert",
    "order from Spice House 7, whatever they recommend",
    "yes please",
    "order",
    "where is my food from R001",
    "something from the other place",
    "",
  ])("%j is not", (text) => expect(isVague(text)).toBe(false));
});

describe("picking from an offer", () => {
  it.each([
    "The first one, please.",
    "second",
    "the last option",
    "number 2",
    "that one",
    "ok the first one",
    "pehla wala",
  ])("%j picks", (text) => expect(isPick(text)).toBe(true));
  it.each([
    "one dosa",
    "the first restaurant has what?",
    "first show me desserts",
    "yes",
    "that is too expensive",
  ])("%j does not", (text) => expect(isPick(text)).toBe(false));
});

describe("wishes", () => {
  it.each([
    "order something spicy under 300, no peanuts",
    "a spicy dosa",
    "kuch teekha",
    "300 ke andar kuch spicy mangwao",
  ])("%j wants spicy", (text) => expect(wantsSpicy(text)).toBe(true));
  it.each(["not spicy please", "nothing too spicy", "something spicy and a dessert", "less spicy"])(
    "%j does not force it",
    (text) => expect(wantsSpicy(text)).toBe(false),
  );
  it.each([
    ["that arrives in 30 minutes", 30],
    ["within 45 min", 45],
    ["30 min mein chahiye", 30],
    ["under 300", null],
    ["how long does it take", null],
  ])("%j allows %j minutes", (text, minutes) => expect(minutesLimit(text)).toBe(minutes));
});

describe("naming a restaurant", () => {
  it.each([
    ["order from Spice House 7, whatever they recommend", { name: "Spice House 7", certain: true }],
    ["One Mysore Masala Dosa from Chaat Hub 1, please.", { name: "Chaat Hub 1", certain: true }],
    ["Chaat Hub 1 se dosa mangwao", { name: "Chaat Hub 1", certain: false }],
    ["Order anything from restaurant R013.", { id: "R013" }],
  ])("%j", (text, named) => expect(namedRestaurant(text)).toEqual(named));
  it.each([
    "order 10 paneer biryanis for the office",
    "Order Dosa for 2",
    "from Monday Morning 10 am",
    "Compare R001 and R002",
    "something from 200 to 300",
  ])("%j names none", (text) => expect(namedRestaurant(text)).toBeNull());
});

describe("swaps", () => {
  const cart = [
    { dish_id: "D0001", name: "Mysore Masala Dosa" },
    { dish_id: "D0005", name: "Idli Sambar (Regular)" },
  ];
  it.each([
    ["swap the dosa for medu vada", "D0001"],
    ["replace the idlis with medu vada", "D0005"],
    ["medu vada instead of the dosa", "D0001"],
    ["dosa ki jagah medu vada", "D0001"],
    ["change D0005 to D0007", "D0005"],
    ["swap it for medu vada", undefined],
    ["swap the paneer for medu vada", undefined],
  ])("%j replaces %j", (text, id) => {
    expect(wantsToSwap(text)).toBe(true);
    expect(lineToSwap(text, cart, "D0007")?.dish_id).toBe(id);
  });
  it.each(["add a medu vada", "make it two", "yes", "remove the dosa"])("%j is no swap", (text) =>
    expect(wantsToSwap(text)).toBe(false),
  );
  it("takes the only dish without a name, and never the new dish itself", () => {
    expect(lineToSwap("swap it", cart.slice(0, 1), "D0007")?.dish_id).toBe("D0001");
    expect(lineToSwap("change it to two", cart.slice(0, 1), "D0001")).toBeNull();
  });
  it("reads a quantity, but not from a dish id", () => {
    expect(statesQuantity("swap it for two idlis")).toBe(true);
    expect(statesQuantity("do swap it for D0007")).toBe(false);
  });
});

describe("a new quantity and nothing else", () => {
  it.each([
    "make it two",
    "Make it 2, please!",
    "ok make that three",
    "yes, but make it two",
    "can you make it two?",
    "change it to 4",
    "isko do kar do",
    "2 kar dijiye",
    "इसे दो कर दो",
  ])("%j is one", (text) => expect(onlyChangesQuantity(readable(text))).toBe(true));
  it.each([
    "make it two dosas",
    "make it two and add a lassi",
    "make it spicy",
    "make it 300",
    "make it under 20 minutes",
    "two",
    "kar do",
    "yes",
    "make the dosa two",
  ])("%j is not", (text) => expect(onlyChangesQuantity(readable(text))).toBe(false));
});

describe("clearing the cart", () => {
  it.each([
    "clear my cart",
    "Clear cart!",
    "Please empty the whole basket now",
    "ok, clear out my cart please",
    "can you clear the cart?",
    "Could you please empty my cart",
    "I want to clear my cart",
    "I’d like you to empty my cart",
    "remove everything",
    "delete all items from my cart",
    "take everything out of my cart",
    "cart khali karo",
    "mera cart khali kar do please",
    "cart ko clear kar dijiye",
    "clear cart kar do",
    "cart se sab hata do",
    "sab kuch hata do",
    "kya aap mera cart khali kar sakte ho?",
    "कार्ट खाली कर दो",
    "मेरा कार्ट खाली करो",
    "कार्ट से सब हटा दो",
  ])("%j is an instruction", (text) => expect(wantsToClearCart(readable(text))).toBe(true));
  it.each([
    "should I clear my cart?",
    "should I clear my cart",
    "no need to clear my cart",
    "I didn't ask you to clear my cart",
    "I didn’t ask you to clear my cart",
    "please don’t clear my cart",
    "clear my cart?",
    "how do I clear my cart?",
    "who told you to empty my cart",
    "can I clear my cart?",
    "you clear my cart every time",
    "I don't want to clear my cart",
    "clear my cart and add two idlis",
    "clear my cart except the dosa",
    "clear everything but the naan",
    "remove all peanuts",
    "is it an empty cart",
    "clear cart nahi karna",
    "cart khali mat karo",
    "cart khali nahi karna",
    "nahi cart khali karo",
    "empty cart kyun hai",
    "cart khali kyun hai?",
    "cart khali kar diya kya",
    "kya main cart khali kar doon?",
    "kya cart khali hai",
    "sab hata diya kya?",
    "कार्ट खाली मत करो",
    "कार्ट खाली नहीं करना",
    "कार्ट खाली क्यों है",
    "क्या मैं कार्ट खाली कर दूँ?",
    "",
  ])("%j is not", (text) => expect(wantsToClearCart(readable(text))).toBe(false));
});
