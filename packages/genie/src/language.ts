// Reads the few things in a user's message that code must decide, not a model: consent, cancellation and limits.
// Limits found here can only make the server's rules stricter. When in doubt, consent is not given.

const words = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}?]+/gu, " ")
    .trim();

const YES =
  /\b(yes|yep|yeah|yup|ok|okay|sure|confirm|confirmed|proceed|haan|haanji|bilkul|go ahead|do it|place (it|order|the order|my order|this order)|kar do|kardo|kar dijiye|theek hai|thik hai)\b|हाँ|हां|ठीक है|कर दो/gu;
const FILLER = /\b(please|pls|the|my|this|order|it|now|ji)\b|जी/gu;

/** True only when the whole message says yes. "Yes, but make it two" and "yes?" are not consent. */
export function isConsent(text: string): boolean {
  const said = words(text);
  if (!said || said.includes("?")) return false;
  const rest = said.replace(YES, " ");
  return rest !== said && rest.replace(FILLER, " ").trim() === "";
}

const CANCEL = /\b(cancel|cancelled|call (it|the order) off|call off)\b|कैंसिल|रद्द/u;
const NOT_CANCEL = /\b(don'?t|do not|never|mat|not) (\w+ ){0,2}cancel/i;
export const wantsToCancel = (text: string): boolean => CANCEL.test(words(text)) && !NOT_CANCEL.test(text);

const MONEY = String.raw`(₹|rs\.?|inr)?\s*(\d[\d,]*)\b`;
const NOT_MONEY = String.raw`(?!\s*(?:-?\s*(?:min|hour|hr|km|star|%|people|person|calor|kcal)|(?:rupees\s*|rs\.?\s*)?(?:each|per|apiece)))`;
const LIMITS = [
  new RegExp(
    String.raw`\b(?:under|below|within|less than|cheaper than|max(?:imum)?(?: of)?|up ?to|not more than|no more than|at most|budget(?: is| of)?)\s*${MONEY}${NOT_MONEY}`,
    "gi",
  ),
  new RegExp(String.raw`${MONEY}\s*(?:rupees|rupaye|rs\.?)?\s*(?:ke andar|se kam|or less|max)\b`, "gi"),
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
const LIST = String.raw`${FOOD}(?:\s*(?:,|and|or|&|\/)\s*(?:and |or |no )?${FOOD})*`;
const AVOID = [
  new RegExp(
    String.raw`\b(?:no|without|avoid|don'?t eat|can'?t (?:eat|have))\s+(?:any\s+)?(${LIST})\b`,
    "gi",
  ),
  new RegExp(String.raw`\b(${FOOD})[ -](?:free|allergy|allergic)\b`, "gi"),
];
const ALLERGIC = /(?<!\bnot )\b(?:allergic|allergy|allergies) to\s+([^.!?;]+)/gi;
const NOT_FOOD = new Set([
  "",
  "it",
  "that",
  "this",
  "them",
  "anything",
  "nothing",
  "everything",
  "some",
  "any",
]);

/**
 * Foods the user says they must avoid. "Allergic to sesame" is kept even though restaurants do not report sesame:
 * the server then refuses, because it cannot check.
 */
export function foodsToAvoid(text: string): string[] {
  const split = (list: string) => list.toLowerCase().split(/\s*(?:,|&|\/|\band\b|\bor\b)\s*/);
  const listed = AVOID.flatMap((p) => [...text.matchAll(p)].flatMap((m) => split(m[1]!)));
  const declared = [...text.matchAll(ALLERGIC)].flatMap((m) => {
    // Only the start of each item: "soy please suggest something" means soy.
    const items = split(m[1]!).map((item) => /^tree ?nuts?|^[\p{L}-]+/u.exec(item)?.[0] ?? "");
    // After the first item, unknown words are more likely the next part of the sentence than a food.
    return items.filter((item, i) => i === 0 || new RegExp(`^${FOOD}$`, "i").test(item));
  });
  return [...new Set([...listed, ...declared].map((f) => f.replace(/^no /, "").trim()))].filter(
    (f) => !NOT_FOOD.has(f),
  );
}
