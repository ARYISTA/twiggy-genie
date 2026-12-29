import type { City } from "@twiggy/contracts";

// Reads the few things in a user's message that code must decide, not a model: consent, cancellation and limits.
// Limits found here can only make the server's rules stricter. When in doubt, consent is not given.

const words = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}?]+/gu, " ")
    .trim();

/** Every way to say yes, and what else agrees to one question only. */
const yesOr = (more: string) =>
  new RegExp(
    String.raw`\b(yes+|yep|yeah|yup|ok|okay|sure|confirm|confirmed|proceed|haan|haanji|han ji|bilkul|go ahead|go for it|do it|kar do|kardo|kar dijiye|theek hai|thik hai|${more})\b|हाँ|हां|ठीक है|कर दो`,
    "gu",
  );
const YES = yesOr("place (?:it|order|the order|my order|this order)");
const FILLER = /\b(please|pls|the|my|this|order|it|now|ji)\b|जी|ऑर्डर|आर्डर/gu;

/** Symbols that agree with a yes, in any skin tone. */
const POSITIVE = /(?:[👍👌✅✔☑🙏🙌👏🤝💯🎉🥳😀😃😄😁😊🙂😋😍❤]\p{Emoji_Modifier}?\uFE0F?)|:-?\)/gu;
/** Any other symbol, such as 👎 or ":(", can take the yes back. The list has joiners, which Hindi words can contain. */
const OTHER_SYMBOL = /[^\p{L}\p{M}\p{N}\s.,!?'"‘’“”*…।\u2010-\u2015\u200B-\u200D\uFEFF-]/u;

/** True only when the whole message is made of these words, with at least one that says yes. */
function saysOnly(text: string, yes: RegExp, filler: RegExp): boolean {
  const plainText = text.replace(POSITIVE, " ");
  const said = words(plainText);
  if (!said || said.includes("?") || OTHER_SYMBOL.test(plainText)) return false;
  const rest = said.replace(yes, " ");
  return rest !== said && rest.replace(filler, " ").trim() === "";
}

/** Agreement to an order. "Yes, but make it two" and "yes?" are not consent. */
export const isConsent = (text: string): boolean => saysOnly(text, YES, FILLER);

const REPLACE_YES = yesOr("replace");
const REPLACE_FILLER = /\b(please|pls|the|my|this|it|now|ji|cart)\b|जी/gu;

/** Agreement to replace the cart. Words about ordering, such as "place the order", answer another question. */
export const agreesToReplace = (text: string): boolean => saysOnly(text, REPLACE_YES, REPLACE_FILLER);

const REMOVE =
  /\b(remove|delete|drop|discard|take (it|that|this|them) (off|out)|clear|empty|swap|replace|change|switch|instead|without|forget|never ?mind|don ?t (want|order|need)|do not (want|order|need)|hata|hatao|nikal|nikalo|badal|nahi|nahin)\b|हटा|निकाल|बदल/u;
/** Whether the message can mean that a dish should leave the cart. */
export const wantsToRemove = (text: string): boolean => REMOVE.test(words(text));

/** The cart in an instruction: "my cart", "the whole basket", "everything in my cart". */
const MY_CART = "(?:(?:my|the|this|whole|entire) )*(?:cart|basket)";
const ALL_ITEMS = "(?:everything|all|it all|all (?:of )?(?:(?:the|my|these) )?(?:items|dishes|things))";
const KAR_DO =
  "(?:kar|karo|kardo|kar do|kar de|kar dena|kar dijiye|kar dein|kijiye|kariye|karna|karna hai|kar sakte (?:ho|hain?))";
const MERA_CART = "(?:(?:mera|mere|apna|yeh|pura|poora|sara|saara) )*(?:cart|basket)";
const SAB = "(?:sab|sab kuch|sabhi|sara|saara)(?: (?:items?|dish|dishes|saman|samaan))?";
const HATA_DO = "(?:hata|nikal|remove kar|delete kar|clear kar) (?:do|de|dena|dijiye|dein)|hatao|nikalo";
/** All ways to ask for an empty cart. Only a message that is one of these from start to end counts. */
const CLEAR_CART = [
  `(?:clear|empty|reset|discard|wipe|clean)(?: out)? (?:everything (?:in|from) )?${MY_CART}(?: ${KAR_DO})?`,
  `(?:remove|delete|clear|discard) ${ALL_ITEMS}(?: (?:from|in) ${MY_CART})?`,
  `take ${ALL_ITEMS} out(?: of ${MY_CART})?`,
  `${MERA_CART} (?:ko )?(?:pura |poora )?(?:khali|khaali|saaf|clear|empty) ${KAR_DO}`,
  `(?:${MERA_CART} (?:mein )?se )?${SAB} (?:${HATA_DO})`,
].join("|");
const BEFORE = "(?:(?:please|pls|kripya|ok|okay|yes|haan|hey|genie|just|now|actually|abhi) )*";
const AFTER = "(?: (?:please|pls|now|right now|completely|for me|thanks|thank you|genie|ji|abhi))*";
const ASK_YOU = "(?:(?:can|could|will|would) you|kya (?:aap|tum)) (?:please )?";
const I_WANT = "(?:i (?:want|need|would like|d like) (?:you )?to|go ahead and) ";
const CLEAR = new RegExp(`^${BEFORE}(?:${ASK_YOU}|${I_WANT})?(?:${CLEAR_CART})${AFTER}$`);
const CLEAR_ASKED = new RegExp(`^${BEFORE}${ASK_YOU}(?:${CLEAR_CART})${AFTER}$`);
/**
 * The whole message tells Genie to empty the cart. A "not", a second wish or any other word leaves it to the model, and
 * so does a question, unless it is a polite "can you clear my cart?".
 */
export function wantsToClearCart(text: string): boolean {
  const said = words(text);
  return said.includes("?")
    ? CLEAR_ASKED.test(said.replaceAll("?", " ").replace(/\s+/g, " ").trim())
    : CLEAR.test(said);
}

const PROFILE_CHANGE = [
  /\b(remove|delete|drop|change|update|edit|switch|ignore|forget|disable|turn off|lift|set|raise|increase|clear|skip|relax)\b ((?!(?:in|within|under|for|with|that|this dish|to)\b)\w+ ){0,4}(allerg\w*|diet|budget|profile|restrictions?)\b/,
  /\b(no longer|not|isn t|am not|m not) allergic\b/,
  /\b(peanuts?|nuts?|gluten|dairy|milk|eggs?|soy|shellfish|prawns?) (is|are) (fine|ok|okay|allowed|safe) (today|now|for me)\b/,
  /\bi (can )?eat (meat|chicken|fish|eggs?|non ?veg|everything|anything) now\b/,
];
/** The user wants a looser profile. Only the profile settings can do that. */
export const wantsProfileChange = (text: string): boolean => PROFILE_CHANGE.some((p) => p.test(words(text)));

const CANCEL = /\b(cancel|cancelled|call (it|the order) off|call off)\b|कैंसिल|रद्द/u;
const NOT_CANCEL = [
  /\b(don ?t|do not|never|mat|not|nahi|nahin|nhi) (\w+ ){0,2}cancel/,
  /\bcancel (\w+ )?(mat|nahi|nahin|nhi|na (kar\w*|ho\w*))\b/,
  // Questions about a cancellation that already happened.
  /\b(why|kyun?|kyon|did (you|it|they|the|my)) (\w+ ){0,4}cancel/,
  /\b(is|was|were|got|been) cancelled\b/,
  // A dish leaves the cart. The order stays.
  /\bcancel (\w+ ){1,6}(from|in) (my |the )?(cart|basket)\b/,
  /\b(cart|basket) (mein )?se (\w+ ){0,3}cancel/,
];
/** Whether the message can be a request to cancel an order. Genie still asks before it cancels. */
export const wantsToCancel = (text: string): boolean => {
  const said = words(text);
  return CANCEL.test(said) && !NOT_CANCEL.some((p) => p.test(said));
};

const CANCEL_YES = yesOr("cancel (?:it|order|the order|my order|this order)");
const CANCEL_FILLER = /\b(please|pls|the|my|this|it|order|now|ji|cancel)\b|जी|कैंसिल|रद्द|ऑर्डर/gu;
/** Agreement to cancel the order that Genie named. "Cancel" alone can also mean to drop the question. */
export const agreesToCancel = (text: string): boolean => saysOnly(text, CANCEL_YES, CANCEL_FILLER);

const MONEY = String.raw`(₹|rs\.?|inr)?\s*(\d[\d,]*)\b`;
const NOT_MONEY = String.raw`(?!\s*(?:-?\s*(?:min|hour|hr|km|star|%|people|person|calor|kcal)|(?:rupees\s*|rs\.?\s*)?(?:each|per|apiece)))`;
const LIMITS = [
  new RegExp(
    String.raw`\b(?:under|below|within|less than|cheaper than|max(?:imum)?(?: of)?|up ?to|not more than|no more than|at most|budget(?: is| of)?)\s*${MONEY}${NOT_MONEY}`,
    "gi",
  ),
  new RegExp(
    String.raw`${MONEY}\s*(?:rupees|rupay[ea]|rupaiye|rs\.?)?\s*(?:ke andar|ke neeche|ke niche|se kam|tak|or less|max)\b`,
    "gi",
  ),
];

/** The spending limit in the message, such as 300 for "under ₹300". Without a currency, small numbers are ignored. */
export function spendingLimit(text: string): number | null {
  const found = LIMITS.flatMap((pattern) =>
    [...text.matchAll(pattern)]
      .map((m) => ({ currency: m[1], value: Number(m[2]!.replaceAll(",", "")) }))
      .filter((m) => m.value > 0 && m.value <= 1_000_000 && (m.currency || m.value >= 50))
      .map((m) => m.value),
  );
  return found.length ? Math.min(...found) : null;
}

const FOOD = String.raw`(?:tree ?nuts?|peanuts?|groundnuts?|nuts?|almonds?|cashews?|walnuts?|pistachios?|hazelnuts?|soya|soy|dairy|milk|lactose|gluten|wheat|eggs?|shellfish|prawns?|shrimps?|crabs?|lobsters?)`;
const LIST = String.raw`${FOOD}(?:\s*(?:,|and|or|&|\/)\s*(?:and |or |no )?(?:(?:any|all|some) (?:(?:kinds?|types?|sorts?) of )?|(?<=\b(?:and|or) )the )?${FOOD})*`;
/** What may stand before the food: "any kind of nuts", "the peanuts", "anything with milk". */
const SOME = String.raw`(?:(?:any|all|every|some|most|both|the|a|an|my|these|those|certain|following:?|(?:kinds?|types?|sorts?|forms?|lots?) of|of|(?:anything|everything|something|things?|foods?|dish(?:es)?|products?) (?:with|containing|like|made (?:with|of|from)|(?:that|which) (?:has|have|contains?|includes?)))\s+)*`;
const CANNOT = String.raw`(?:(?:do|does)(?:n'?t| not) eat|never eat|(?:can(?:'?t| ?not)|must(?:n'?t| not)|should(?:n'?t| not)|not able to|unable to|not allowed to) (?:eat|have|take|drink|consume|tolerate|digest))`;
const AVOID = [
  // "No the milk is fine" is an answer and not a wish.
  new RegExp(
    String.raw`\b(?:no(?!\s+(?:the|a|an|my|these|those|all|both|some|most)\b)|without|avoid|${CANNOT})\s+${SOME}(${LIST})\b`,
    "gi",
  ),
  new RegExp(String.raw`\b(${FOOD})[ -]free\b`, "gi"),
  new RegExp(String.raw`\b(${LIST})[ -](?:allergy|allergies|allergic)\b`, "gi"),
  new RegExp(
    String.raw`\ballerg(?:y|ies|ic)(?:\s+(?:is|are|includes?)(?:\s+to)?\s*:?|\s*:)\s*${SOME}(${LIST})\b`,
    "gi",
  ),
];
/** Hindi names of foods that people avoid. */
const HINDI_FOODS: Record<string, string> = {
  moongphali: "peanut",
  mungfali: "peanut",
  moongfali: "peanut",
  doodh: "milk",
  dudh: "milk",
  anda: "egg",
  ande: "egg",
  andaa: "egg",
  kaju: "cashew",
  badam: "almond",
  pista: "pistachio",
  akhrot: "walnut",
  jhinga: "prawn",
  jheenga: "prawn",
  gehu: "wheat",
  gehun: "wheat",
};
const inEnglish = (text: string) =>
  text.replace(/\p{L}+/gu, (w) => HINDI_FOODS[w.toLowerCase()] ?? w).replace(/\b(aur|ya)\b/gi, "and");
/** The same wishes in Hinglish: "peanut se allergy hai", "bina doodh ke", "egg nahi chahiye". */
const AVOID_HINGLISH = [
  new RegExp(
    String.raw`\b(${LIST}) (?:(?:wal[aei]|val[aei]) (?:\p{L}+ )?)?(?:se|ki|ka) (?:\p{L}+ ){0,2}allerg`,
    "giu",
  ),
  new RegExp(String.raw`\ballerg(?:y|ic) (?:hai|hoon|hain),? (${LIST}) se\b`, "gi"),
  new RegExp(String.raw`\bbina (${LIST})\b`, "gi"),
  new RegExp(String.raw`\b(${LIST}) ke bina\b`, "gi"),
  new RegExp(
    String.raw`\b(${LIST}) (?:nahi|nahin|nhi|mat) (?:chahiye|khat[aeiou]|kha|le sak|let[aei]|daal|dal|dena|do|hona|ho)`,
    "gi",
  ),
];
const ALLERGIC = /(?<!\bnot )\b(?:allergic|allergy|allergies) to\s+([^.!?;]+)/gi;
const NOT_FOOD = new Set(
  (
    " it that this them these those anything nothing everything something some any all the both a an certain most " +
    "many few lots other food foods dish dishes thing things stuff what which in on at for from with of to me you i"
  ).split(" "),
);
/** Phones type ’ in "can’t". The patterns below know ' only. */
const plain = (text: string) => text.replace(/[’‘ʼ´`＇]/g, "'").replace(/\s+/g, " ");
const splitList = (list: string) => list.toLowerCase().split(/\s*(?:,|&|\/|\band\b|\bor\b)\s*/);
const withoutSome = (item: string) => item.replace(new RegExp(`^(?:no )?${SOME}`, "i"), "").trim();

/**
 * Foods the user says they must avoid. "Allergic to sesame" is kept even though restaurants do not report sesame:
 * the server then refuses, because it cannot check.
 */
export function foodsToAvoid(message: string): string[] {
  const text = inEnglish(plain(message));
  const split = (list: string) => splitList(list).map(withoutSome);
  const listed = [...AVOID, ...AVOID_HINGLISH].flatMap((p) =>
    [...text.matchAll(p)].flatMap((m) => split(m[1]!)),
  );
  const declared = [...text.matchAll(ALLERGIC)].flatMap((m) => {
    // Only the start of each item: "soy please suggest something" means soy.
    const items = split(m[1]!).map((item) => /^tree ?nuts?|^[\p{L}-]+/u.exec(item)?.[0] ?? "");
    // After the first item, unknown words are more likely the next part of the sentence than a food.
    return items.filter((item, i) => i === 0 || new RegExp(`^${FOOD}$`, "i").test(item));
  });
  return [...new Set([...listed, ...declared])].filter((f) => !NOT_FOOD.has(f));
}

const ALLERGY = /\ballerg(?:y|ies|ic)\b/;
const NO_ALLERGY =
  /\b(?:no|not|without|never|(?:do|does|have|has)(?:n't|nt| not)(?: have| had)?) (?:(?:any|known|food|a|an|the|such|really|other) )*allerg(?:y|ies|ic)\b|\ballerg(?:y|ies|ic) (?:nahi|nahin|nhi|nai)\b/g;
const ABOUT_ALLERGIES =
  /\ballerg(?:y|ies|ic)[ -](?:info\w*|warnings?|notes?|advice|settings?|details?|data|labels?)\b/g;
/** "Anything I'm allergic to" means the allergies that are already known. */
const KNOWN_ONES =
  /\b(?:that|what|which|anything|something|things?|foods?|dish(?:es)?) (?:i'?m|i am) allergic to\b/g;
const NEW_ONE =
  /\ballergic to \S|\b(?:have|has|got|having) (?:an?|another|one more) (?:[\p{L}-]+ ){0,3}allerg|\b(?:another|new|other|one more) (?:[\p{L}-]+ )?allerg|\bse (?:\p{L}+ ){0,2}allerg/u;

/**
 * The message speaks of an allergy, but no food was understood. Code then asks, because a model may miss it. When some
 * allergies are known already, only a new one counts: "remember my allergies" needs no question.
 */
export function mentionsUnclearAllergy(message: string, someKnown: boolean): boolean {
  if (foodsToAvoid(message).length || wantsProfileChange(message)) return false;
  let said = plain(message).toLowerCase().replace(NO_ALLERGY, " ").replace(ABOUT_ALLERGIES, " ");
  if (someKnown) said = said.replace(KNOWN_ONES, " ");
  return (someKnown ? NEW_ONE : ALLERGY).test(said);
}

/** Around the food in an answer: "it's peanuts", "til se", "sesame please". */
const AROUND = new Set(
  "it s i m am is are to se hai hain hoon ki ka mujhe mujhko mera meri my mainly mostly only just also please pls ji allergy allergies allergic".split(
    " ",
  ),
);
/** With one of these, an unknown word is no food: "not sure", "show me dosa". */
const NO_ANSWER = new Set(
  (
    "yes yep yeah yup ok okay sure haan nahi nahin no not none nope never mind don dont know idea pata maloom skip thanks " +
    "thank problem hi hello show find order get give want add track cancel cart remove where why how who when dikhao do kya"
  ).split(" "),
);
/**
 * The foods in the answer to "Which food are you allergic to?". There a bare "peanuts" or "sesame" is an allergy. An
 * unknown food must be short, and `namesDish` says that the message asks for a dish instead.
 */
export function allergyAnswer(message: string, namesDish: boolean): string[] {
  const text = inEnglish(plain(message)).replace(/[.!?;:]+/g, ",");
  const answered = splitList(text).flatMap((item) => {
    const known = item.match(new RegExp(String.raw`\b${FOOD}\b`, "gi"));
    if (known) return known;
    const spoken = item
      .replace(/[^\p{L}\p{M}-]+/gu, " ")
      .trim()
      .split(" ");
    const rest = withoutSome(spoken.filter((w) => !AROUND.has(w)).join(" ")).split(" ");
    const isFood = !namesDish && rest.length <= 2 && !rest.some((w) => NOT_FOOD.has(w) || NO_ANSWER.has(w));
    return isFood ? [rest.join(" ")] : [];
  });
  return [...new Set([...foodsToAvoid(message), ...answered])];
}
/** "None" or "no allergies" as the answer to that question. */
export const deniesAllergy = (text: string): boolean =>
  plain(text).toLowerCase().search(NO_ALLERGY) >= 0 ||
  /^(?:no|none|nope|nothing|never ?mind|nahi|nahin|nhi|koi nahi|kuch nahi)\b(?! (?:idea|pata|maloom))/.test(
    words(text),
  );

const GENERIC =
  /^(something|anything|food|meals?|dish|dishes|snacks?|lunch|dinner|breakfast|kuch|khana|hungry|bhook|bhookh)$/;
const EMPTY_WORDS = new Set(
  (
    "a an the to of for i m am we us me my you can could would like want need get give bring order find show suggest " +
    "recommend please pls some any nice good tasty yummy delicious great best now today tonight feel feeling eat " +
    "eating have having is so very really accha acha achha badhiya mast mangwao mangao mangwa lagi hai ho do dikhao de dedo"
  ).split(" "),
);
/** True when the whole message says only that the user wants food: no dish, taste, price, cuisine or place. */
export function isVague(text: string): boolean {
  const said = words(text).replaceAll("?", " ").split(" ").filter(Boolean);
  return said.some((w) => GENERIC.test(w)) && said.every((w) => GENERIC.test(w) || EMPTY_WORDS.has(w));
}

const PICK =
  /^(ok |okay |yes |haan )?(i ll take |i want |give me |order |add )?(the )?(((first|second|third|fourth|fifth|last|1st|2nd|3rd) (one|option|dish)?)|(first|second|third|last)|(number |option )\d|that( one)?|(pehla|pehle|dusra|doosra|teesra) ?(wala|vala)?)( please| pls)?$/;
/** "The first one, please": chooses from what Genie just offered. */
export const isPick = (text: string): boolean => PICK.test(words(text));

/** Messages about several wishes, or about what not to get, are left to the model. */
const SEVERAL = /\b(and|also|plus|with|aur|or|but|not|no|without|except|other than|besides|less|too)\b/;
export const wantsSpicy = (text: string): boolean =>
  /\b(spicy|teekha|tikha|teekhi)\b/.test(words(text)) &&
  !SEVERAL.test(words(text).split(/\b(?:spicy|teekha|tikha|teekhi)\b/)[0]!) &&
  !/\b(and|aur|plus|also)\b/.test(words(text));

/** "Jain food": a wish for this message. A Jain profile needs no such word, because the server always applies it. */
export const wantsJain = (text: string): boolean =>
  /(?<!\b(?:not|non|no) )\bjain\b/.test(words(text)) && !/\bor\b/.test(words(text));

const CITY_NAMES: Record<City, RegExp> = {
  Bengaluru: /\b(bengaluru|bangalore)\b/,
  Mumbai: /\b(mumbai|bombay)\b/,
  Delhi: /\bdelhi\b/,
  Hyderabad: /\bhyderabad\b/,
  Pune: /\bpune\b/,
  Chennai: /\b(chennai|madras)\b/,
};
/** Whether the message itself names this city. Only then may a search leave the delivery city. */
export const namesCity = (text: string, city: unknown): boolean =>
  typeof city === "string" && Object.hasOwn(CITY_NAMES, city) && CITY_NAMES[city as City].test(words(text));

/** The message names more than one thing, such as "a dosa and something sweet". */
export const hasSeveralWishes = (text: string): boolean =>
  /[,&]/.test(text) || /\b(and|also|plus|with|aur|or|ya)\b/.test(words(text));

/** The longest delivery time in the message, such as 30 for "arrives in 30 minutes". */
export function minutesLimit(text: string): number | null {
  const found = [
    ...text.matchAll(/\b(?:in|within|under|below|less than|at most|max)\s+(\d{1,3})\s*-?\s*min/gi),
    ...text.matchAll(/\b(\d{1,3})\s*min\w*\s+(?:mein|ke andar|or less)\b/gi),
  ].map((m) => Number(m[1]));
  return found.length ? Math.max(1, Math.min(...found)) : null;
}

const SWAP =
  /\b(swap|replace|exchange|switch|instead|rather than|badal|badlo|ki jagah|ke badle)\b|\bchange\b.*\b(to|for|with|into)\b/;
export const wantsToSwap = (text: string): boolean => SWAP.test(words(text));

const ONLY_QUANTITY = new RegExp(
  "^(?:(?:yes|ok|okay|haan|but|and|please|pls|can you|could you) )*(?:" +
    "(?:make|change|set) (?:it|that|this|them)(?: to)? (?:\\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)" +
    "|(?:(?:isko|ise|isse|usko|use|iske|yeh|ye) )?(?:\\d{1,2}|do|teen|char|chaar|paanch|panch) (?:kar do|kardo|kar dena|kar dijiye|karo)" +
    ")(?: (?:please|pls|now|ji|instead))*$",
);
/** "Make it two" and nothing else: a new quantity, without the dish it is for. */
export const onlyChangesQuantity = (text: string): boolean => ONLY_QUANTITY.test(wordsOf(text).join(" "));

const NUMBER = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|ek|teen|char|paanch)\b/;
/** Whether the message states a quantity. Dish ids do not count, because words keep "d0007" whole. */
export const statesQuantity = (text: string): boolean => NUMBER.test(words(text));

/** The cart line that the message wants to swap out, or null when that is not clear. */
export function lineToSwap<T extends { dish_id: string; name: string }>(
  text: string,
  lines: readonly T[],
  newDish: string,
): T | null {
  const others = lines.filter((l) => l.dish_id !== newDish);
  if (lines.length === 1) return others[0] ?? null;
  const said = words(text);
  // "Swap X for Y", "Y instead of X": only the X part names the old dish.
  const old =
    /\b(?:instead of|rather than) (.+)/.exec(said)?.[1] ??
    /\b(?:swap|replace|exchange|switch|change) (.+?) (?:for|with|to|into|by)\b/.exec(said)?.[1] ??
    /^(.+?) (?:ki jagah|ke badle)\b/.exec(said)?.[1] ??
    said;
  const heard = new Set(old.split(" "));
  const scored = others
    .map((line) => {
      const name = words(line.name.replace(/\(.*/, "")).split(" ");
      const hits = name.filter((w) => heard.has(w) || heard.has(`${w}s`)).length;
      return { line, score: heard.has(line.dish_id.toLowerCase()) ? 10 : hits };
    })
    .sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  return best && best.score > 0 && best.score > (next?.score ?? 0) ? best.line : null;
}

/** A restaurant the message names: an id such as R013, or a name with its number, such as "Spice House 7". */
export function namedRestaurant(text: string): { id: string } | { name: string; certain: boolean } | null {
  const ids = [...new Set([...text.matchAll(/\bR\d{3}\b/g)].map((m) => m[0]))];
  if (ids.length) return ids.length === 1 ? { id: ids[0]! } : null;
  const unit = String.raw`(?!\s*(?:-?\s*(?:min|hour|hr|am|pm|km|rs|rupee|people|star|%)))`;
  const names = [
    ...text.matchAll(
      new RegExp(String.raw`\b(?:(from|at)\s+)?((?:\p{Lu}[\p{L}&']*\s+){2,4}\d{1,3})\b${unit}`, "gu"),
    ),
  ];
  if (names.length !== 1) return null;
  // Without "from", capitals may only start a sentence, so a missing restaurant is then no proof.
  return { name: names[0]![2]!, certain: names[0]![1] !== undefined };
}

const ORDERING = /\b(order|get|want|add|deliver|bring|send|buy|give|mangwa\w*|manga\w*|dedo)\b/;
export const wantsToOrder = (text: string): boolean => ORDERING.test(words(text));

/** Whether each of these words starts a word of the text. The commerce search compares names the same way. */
export function containsWords(asked: readonly string[], text: string): boolean {
  const available = words(text).split(" ");
  return asked.every((q) => available.some((w) => w.startsWith(q.length > 3 ? q.replace(/s$/, "") : q)));
}
export const wordsOf = (text: string): string[] =>
  words(text).replaceAll("?", " ").split(" ").filter(Boolean);
