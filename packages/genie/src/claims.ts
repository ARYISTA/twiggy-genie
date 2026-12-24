// Finds statements in a model's reply that only the server can prove. Code then checks them, and replaces what is false.

import { toRoman } from "./roman.js";

/** One sentence with the white space after it, so that a reply can be put together again. */
export function sentencesOf(text: string): string[] {
  const parts =
    text.match(/[^\n]*?(?:[.!?।]+(?=[*_)"'”’]*(?:\s|$))[*_)"'”’]*[^\S\n]*|\n+|$)/g)?.filter(Boolean) ?? [];
  const joined: string[] = [];
  for (const part of parts) {
    // The "1." of a list belongs to its line.
    if (/^\s*\d+\.\s*$/.test(joined.at(-1) ?? "")) joined[joined.length - 1] += part;
    else joined.push(part);
  }
  return joined;
}
/** Hindi is read in English letters, so that a claim in Devanagari is checked like one in Hinglish. */
const plain = (sentence: string) =>
  toRoman(sentence)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/[*_`]/g, "")
    .trim();

const NOT_ASSERTED =
  /(?:n't|\b(?:not|never|nothing|cannot|if|once|when|after|until|before|unless|whether|to|would|will|shall|can|could|should|let me))\s+(?:\S+\s+){0,2}$/;
/** True when the sentence states this as a fact. Questions, conditions and negations are no claims. */
function asserts(sentence: string, patterns: readonly RegExp[]): boolean {
  const said = plain(sentence);
  if (/\?["')]*$/.test(said)) return false;
  return patterns.some((p) => {
    const at = said.search(p);
    return at >= 0 && !NOT_ASSERTED.test(said.slice(0, at));
  });
}

const I_DID = String.raw`\b(?:i|we)(?:'ve| have)?(?: just| now| also| already| successfully)*`;
const IS = String.raw`(?:is|are|was|were|has been|have been|'s)(?: now| currently| already| successfully| completely)*`;

const CART_EMPTY = [
  new RegExp(String.raw`\b(?:cart|basket) ?${IS} (?:empty|cleared|emptied|reset)\b`),
  new RegExp(
    String.raw`${I_DID} (?:cleared|emptied|reset|wiped) (?:out )?(?:your|the|this) (?:\w+ )?(?:cart|basket)`,
  ),
  /^(?:done[,!.]? )?(?:cart|basket) (?:is )?(?:cleared|emptied|empty)\b/,
  /\b(?:you have|there is|there's) (?:an empty (?:cart|basket)|nothing in (?:your|the) (?:cart|basket))/,
  /\bnothing (?:is )?(?:left )?in (?:your|the) (?:cart|basket)\b/,
  /\b(?:cart|basket) (?:ab |abhi |bilkul )*(?:khali|khaali|saaf|clear|empty) (?:hai|ho|kar di)/,
];
export const claimsEmptyCart = (sentence: string) => asserts(sentence, CART_EMPTY);

const CART = String.raw`(?:your|the) (?:cart|basket)`;
const ADDED = [
  new RegExp(String.raw`${I_DID} added\b(?!.{0,40}\b(?:allerg|diet|budget|profile))`),
  new RegExp(String.raw`${IS} added to ${CART}`),
  /\bcart mein (?:add|daal) (?:kar )?(?:di|ho ga)/,
];
const REMOVED = [
  new RegExp(String.raw`${I_DID} (?:removed|deleted|taken)\b(?!.{0,40}\b(?:allerg|diet|budget|profile))`),
  new RegExp(String.raw`${IS} (?:removed|deleted) from ${CART}`),
];
export const claimsAdded = (sentence: string) => asserts(sentence, ADDED);
export const claimsRemoved = (sentence: string) => asserts(sentence, REMOVED);

const ORDER_PLACED = [
  new RegExp(String.raw`\border\b[^.!?]{0,70}? ?${IS} (?:placed|confirmed|completed?|booked)\b`),
  new RegExp(String.raw`${I_DID} (?:placed|confirmed|booked|ordered) (?:your|the|an?|this|it)\b`),
  /^(?:\w+[,!] )?order (?:placed|confirmed)\b/,
  /\border (?:place|confirm|book) (?:ho ga|ho chuk|kar di)/,
];
const ORDER_CANCELLED = [
  new RegExp(String.raw`\border\b[^.!?]{0,70}? ?${IS} (?:cancell?ed|called off)\b`),
  new RegExp(String.raw`${I_DID} (?:cancell?ed|called off)\b`),
  /^(?:\w+[,!] )?order cancell?ed\b/,
  /\border cancel (?:ho ga|ho chuk|kar di)/,
];
export const claimsOrderPlaced = (sentence: string) => asserts(sentence, ORDER_PLACED);
export const claimsOrderCancelled = (sentence: string) => asserts(sentence, ORDER_CANCELLED);

const OVER_BUDGET = [
  /\b(?:proceed|go ahead|continue|order|place|keep|checkout|check out)\b.{0,40}\b(?:anyway|anyways|regardless)\b/,
  /\b(?:proceed|go ahead|continue|order|place|keep|checkout|check out)\b.{0,60}\b(?:over|above|beyond|despite|exceed\w*|ignor\w*)\b.{0,30}\b(?:budget|overage|limit)\b/,
];
/** Genie offers an order above the budget. The server refuses every one, so the offer is false. */
export const claimsOverBudget = (sentence: string): boolean => {
  const said = plain(sentence);
  return (
    OVER_BUDGET.some((p) => p.test(said)) &&
    !/\b(?:cannot|can't|can not|won't|not able|unable|not possible)\b/.test(said)
  );
};

const BLOCKED = [
  /\b(?:is|are|was|were|be|been|being|get|gets) (?:also |all |both |automatically )*(?:blocked|restricted|excluded|filtered out|off limits|not allowed|unavailable to you)\b/,
  /\byou (?:cannot|can't|may not) (?:order|add|have|eat)\b/,
  /\bi (?:cannot|can't) (?:order|add|offer|suggest|recommend)\b/,
];
/** Genie says that the user's own allergies or diet stop a dish. */
export const claimsBlocked = (sentence: string): boolean =>
  /\b(?:allerg|diet|profile)/.test(plain(sentence)) && asserts(sentence, BLOCKED);

const SETTING = String.raw`(?:(?:your|the|that|this|those|these|my) )?(?:[\w-]+ ){0,3}?(?:allerg\w*|diet\b|dietary\b|budget\b|profile\b|restrictions?\b)`;
const CHANGE = String.raw`(?:remove|update|change|delete|clear|set|raise|increase|lower|edit|modify|switch|disable|turn off|lift|relax|ignore|drop|skip|adjust)`;
const CHANGED = String.raw`(?:removed|updated|changed|deleted|cleared|set|raised|increased|lowered|edited|modified|switched|disabled|turned off|lifted|relaxed|ignored|dropped|adjusted)`;
const PROFILE_CHANGED = [
  new RegExp(String.raw`${I_DID} ${CHANGED} ${SETTING}`),
  new RegExp(String.raw`${I_DID} added (?:[\w-]+ ){1,3}to your (?:allerg|profile|diet)`),
  new RegExp(String.raw`\b(?:allerg(?:y|ies)|diet|budget|profile|restrictions?) ${IS} ${CHANGED}\b`),
];
const PROFILE_OFFERED = [
  new RegExp(
    String.raw`\b(?:i can|i could|i will|i'll|i am able to|i'm able to|shall i|should i|can i|let me|(?:want|like) me to|we can)(?!'t| not|not)(?: (?!not\b)[\w-]+){0,2}? ${CHANGE} ${SETTING}`,
  ),
];
/** A list item or an order to itself, such as "1. Remove the peanut allergy from your profile". */
const PROFILE_OPTION = new RegExp(String.raw`^(?:\d+[.)]|[-•])\s*(?:or )?${CHANGE} ${SETTING}`);
/** Genie says that it changed the profile, or offers to. No tool can do that, so both are always false. */
export const claimsProfileChange = (sentence: string): boolean => {
  const said = plain(sentence);
  return (
    asserts(sentence, PROFILE_CHANGED) ||
    PROFILE_OFFERED.some((p) => p.test(said)) ||
    (PROFILE_OPTION.test(said) && !/\bsettings\b/.test(said))
  );
};
