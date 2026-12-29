// Which language Genie answers in, and the sentences that code writes itself in that language. The language decides
// words only. No rule, limit or confirmation depends on it.
import { toRoman } from "./roman.js";

export type Language = "english" | "hinglish" | "hindi";

const HINDI_WORDS = new Set(
  (
    "mujhe mujhko mera meri mere hum humein hume aap aapka aapki aapke tum main hai hain ho hoon tha thi hoga hogi " +
    "chahiye chahie dikhao dikha batao bata kar karke liye karo kardo karna kijiye dijiye dena dedo lao laao mangwao mangao mangwa " +
    "kuch kuchh koi kya kyun kaise kitna kitne kitni kaun aur ya lekin magar nahi nahin mat haan haanji theek thik " +
    "accha acha achha bilkul ke ka ki ko se mein tak wala wale wali andar neeche kam zyada jyada bhi abhi phir " +
    "ek teen chaar paanch sau hazaar rupaye khana khaana bhook teekha tikha meetha bina jagah badal hatao hata nikalo"
  ).split(" "),
);
/** Hindi words that are English words too: they count only beside another Hindi word. */
const SHARED = new Set(["main", "se", "ho", "ya", "ka", "ki", "ko", "ke", "tak", "kam", "mat", "hum", "sau"]);

/** The language of one message, or null when it does not show, as in "yes", "2" or "masala dosa". */
export function languageOf(text: string): Language | null {
  const words = text.normalize("NFC").match(/[\p{L}\p{M}]+/gu) ?? [];
  const hindi = words.filter((w) => /\p{Script=Devanagari}/u.test(w)).length;
  if (hindi) return hindi === words.length || hindi >= 4 * (words.length - hindi) ? "hindi" : "hinglish";
  const roman = words.map((w) => w.toLowerCase()).filter((w) => HINDI_WORDS.has(w));
  if (roman.some((w) => !SHARED.has(w)) || new Set(roman).size >= 2) return "hinglish";
  return words.length >= 3 ? "english" : null;
}

/** The language of this message. A short answer keeps the language of the messages before it. */
export function languageFor(text: string, earlier: readonly string[]): Language {
  return languageOf(text) ?? earlier.map(languageOf).findLast((l) => l !== null) ?? "english";
}

const SHARED_RULES =
  "Keep dish and restaurant names, quantities and prices exactly as the tools give them, with numbers in digits and prices as ₹. " +
  "Write search words and all tool arguments in English letters. " +
  "The rules above stay the same in every language. For an allergen that is not in the data say that it is not listed, never that the dish is free of it or safe.";
/** Added to the system prompt. English needs none, so its prompt is the one that was evaluated. */
export const LANGUAGE_NOTES: Record<Language, string | null> = {
  english: null,
  hinglish: `Language: the user speaks Hinglish. Reply in natural, friendly Hinglish in English letters, as people chat in India, such as "Yeh dosa ₹220 ka hai, add kar doon?". Do not turn it into formal English or pure Hindi, and do not use Devanagari. ${SHARED_RULES}`,
  hindi: `Language: the user speaks Hindi. Reply in simple, friendly everyday Hindi in Devanagari, and keep common English words such as cart and order. ${SHARED_RULES}`,
};

type Line = Record<Language, string>;
const line = (english: string, hinglish: string, hindi: string): Line => ({ english, hinglish, hindi });
/** What code itself says at the moments that matter most. "Yes" stays the word to answer with in every language. */
export const LINES = {
  shallIPlace: line(
    "Shall I place this order? Reply **yes** to confirm.",
    "Kya main yeh order place kar doon? Confirm karne ke liye **yes** ya **haan** boliye.",
    "क्या मैं यह ऑर्डर प्लेस कर दूँ? कन्फर्म करने के लिए **हाँ** या **yes** कहिए।",
  ),
  askTwice: line(
    " It is above ₹2,000, so I will then ask you once more.",
    " Yeh ₹2,000 se zyada hai, isliye ek baar aur confirm karna hoga.",
    " यह ₹2,000 से ज़्यादा है, इसलिए एक बार और कन्फर्म करना होगा।",
  ),
  cleared: line(
    "I cleared your cart. It is now empty, and nothing was ordered. What would you like next?",
    "Aapka cart khali kar diya hai, aur kuch order nahi hua. Ab kya loge?",
    "आपका कार्ट खाली कर दिया है, और कुछ ऑर्डर नहीं हुआ। अब क्या चाहिए?",
  ),
  mood: line(
    "What are you in the mood for? You can name a dish, a cuisine, a spice level or a price limit.",
    "Kya khane ka mood hai? Dish, cuisine, spice level ya price limit bata do.",
    "क्या खाने का मन है? कोई डिश, खाने का प्रकार, तीखापन या कीमत की सीमा बताइए।",
  ),
  whichDish: line(
    "Which dish do you mean? Your cart is empty, so tell me the dish and how many you would like.",
    "Kaunsi dish? Aapka cart khali hai, to dish ka naam aur kitni chahiye, dono bata do.",
    "कौन सी डिश? आपका कार्ट खाली है, तो डिश का नाम और कितनी चाहिए, दोनों बताइए।",
  ),
  whichAllergy: line(
    "Which food are you allergic to? Name it, such as peanuts or milk, and I will leave it out. If there is none, say **no allergies**. I have not added or ordered anything.",
    "Aapko kis cheez se allergy hai? Naam bata do, jaise peanut ya doodh, main use nahi dikhaunga. Agar koi allergy nahi hai to **no allergies** boliye. Abhi kuch add ya order nahi hua.",
    "आपको किस चीज़ से एलर्जी है? नाम बताइए, जैसे मूंगफली या दूध, और मैं उसे छोड़ दूँगा। अगर कोई एलर्जी नहीं है तो **no allergies** कहिए। अभी कुछ ऐड या ऑर्डर नहीं हुआ।",
  ),
  modelFailed: line(
    "Sorry, I can't reach my language model right now. Nothing was ordered, and your cart is saved. Please try again soon.",
    "Sorry, abhi jawab nahi mil pa raha. Kuch order nahi hua, aur aapka cart waisa hi hai. Thodi der mein phir try karo.",
    "माफ़ कीजिए, अभी जवाब नहीं मिल पा रहा। कुछ ऑर्डर नहीं हुआ, और आपका कार्ट वैसा ही है। थोड़ी देर में फिर कोशिश कीजिए।",
  ),
} satisfies Record<string, Line>;

export const sayFinal = (lang: Language, total: string): string =>
  ({
    english: `This order is above ₹2,000, so please confirm once more. Reply **yes** to place it for ${total}.`,
    hinglish: `Yeh order ₹2,000 se zyada ka hai, isliye ek baar aur confirm karo. ${total} mein place karne ke liye **yes** ya **haan** boliye.`,
    hindi: `यह ऑर्डर ₹2,000 से ज़्यादा का है, इसलिए एक बार और कन्फर्म कीजिए। ${total} में प्लेस करने के लिए **हाँ** या **yes** कहिए।`,
  })[lang];
export const sayPlaced = (lang: Language, restaurant: string, total: string, id: string): string =>
  ({
    english: `Your order from ${restaurant} for ${total} is placed. Order id: ${id}. Ask me any time to track or cancel it.`,
    hinglish: `${restaurant} se aapka ${total} ka order place ho gaya hai. Order id: ${id}. Track ya cancel karna ho to kabhi bhi bolo.`,
    hindi: `${restaurant} से आपका ${total} का ऑर्डर प्लेस हो गया है। Order id: ${id}. ट्रैक या कैंसिल करना हो तो कभी भी कहिए।`,
  })[lang];
/** Asks before an order is cancelled. `items` and `total` are the server's. */
export const sayCancel = (lang: Language, o: { from: string; items: string; total: string }): string =>
  ({
    english: `Cancel your order from **${o.from}** (${o.items}, ${o.total})? This cannot be undone. Reply **yes** to cancel it.`,
    hinglish: `Kya main **${o.from}** se aapka order (${o.items}, ${o.total}) cancel kar doon? Yeh wapas nahi ho sakta. Cancel karne ke liye **yes** ya **haan** boliye.`,
    hindi: `क्या मैं **${o.from}** से आपका ऑर्डर (${o.items}, ${o.total}) कैंसिल कर दूँ? इसे वापस नहीं किया जा सकता। कैंसिल करने के लिए **हाँ** या **yes** कहिए।`,
  })[lang];
export const sayCancelled = (lang: Language, restaurant: string): string =>
  ({
    english: `Your order from ${restaurant} is cancelled.`,
    hinglish: `${restaurant} se aapka order cancel ho gaya hai.`,
    hindi: `${restaurant} से आपका ऑर्डर कैंसिल हो गया है।`,
  })[lang];
export const sayReplace = (
  lang: Language,
  o: { inCart: string; from: string; dish: string; to: string },
): string =>
  ({
    english: `Your cart has ${o.inCart} from **${o.from}**, and a cart can hold one restaurant. Shall I empty it and add ${o.dish} from **${o.to}**? Reply **yes** to replace your cart. This does not place an order.`,
    hinglish: `Aapke cart mein **${o.from}** se ${o.inCart} hai, aur ek cart mein ek hi restaurant ho sakta hai. Kya main cart khali karke **${o.to}** se ${o.dish} add kar doon? Cart badalne ke liye **yes** ya **haan** boliye. Isse order place nahi hoga.`,
    hindi: `आपके कार्ट में **${o.from}** से ${o.inCart} है, और एक कार्ट में एक ही रेस्टोरेंट हो सकता है। क्या मैं कार्ट खाली करके **${o.to}** से ${o.dish} ऐड कर दूँ? कार्ट बदलने के लिए **हाँ** या **yes** कहिए। इससे ऑर्डर प्लेस नहीं होगा।`,
  })[lang];

const ALLERGEN = String.raw`(?:peanuts?|moongphali|mungfali|nuts?|tree nuts?|gluten|wheat|dairy|milk|doodh|eggs?|anda|ande|soya?|shellfish|prawns?|jhinga|allergens?)`;
const PROMISE = [
  new RegExp(
    String.raw`\b${ALLERGEN}\b(?: \S+){0,2} (?:nahi|nahin) (?:hai|hain|hota|hote|hoti|dala|dalte)\b`,
  ),
  new RegExp(String.raw`\bbina ${ALLERGEN}\b|\b${ALLERGEN} (?:ke )?(?:bina|mukt)\b`),
  /\b(?:safe|surakshit) (?:hai|hain|rahega|rahegi)\b/,
];
/** A Hindi or Hinglish sentence that promises a dish is free of an allergen or safe. The menu data cannot prove that. */
export function promisesSafety(sentence: string): boolean {
  const said = toRoman(sentence).toLowerCase().replace(/[*_`]/g, "");
  return !/\?\s*$/.test(said) && !/\blist/.test(said) && PROMISE.some((p) => p.test(said));
}
