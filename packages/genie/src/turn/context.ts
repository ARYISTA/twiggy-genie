import type { schema } from "@twiggy/commerce";
import {
  allergyAnswer,
  deniesAllergy,
  foodsToAvoid,
  isConsent,
  isPick,
  mentionsUnclearAllergy,
  spendingLimit,
} from "../language.ts";
import type { CallReport, Message } from "../llm/types.ts";
import { Lookups } from "../lookups.ts";
import { languageFor } from "../replies.ts";
import { requestedDishes } from "../requested.ts";
import { readable } from "../roman.js";
import { DEFAULT_LIMITS, type Turn } from "./types.ts";

/** What one user message says, and what is remembered while it is answered. */
export function readTurn(turn: Turn) {
  // The checks read English letters and digits. Consent reads the user's own words, so nothing here can add a yes.
  const text = readable(turn.text);
  const earlier = turn.history.filter((m) => m.role === "user").map((m) => m.text);
  const lang = languageFor(turn.text, earlier);
  const limits = turn.limits ?? DEFAULT_LIMITS;
  const { pending } = turn.state;
  const now = turn.now ?? new Date();
  const asked = turn.state.replacement;
  const replacement = asked && new Date(asked.expiresAt) > now ? asked : null;
  const toCancel = turn.state.cancellation;
  const cancellation = toCancel && new Date(toCancel.expiresAt) > now ? toCancel : null;
  const allNames = [...new Set(turn.dishNames?.values() ?? [])];
  const requested = requestedDishes(text, allNames);
  const { allergyAsked } = turn.state;
  const toAvoid = allergyAsked ? allergyAnswer(text, requested.length > 0) : foodsToAvoid(text);
  const someKnown = turn.profile.allergens.length + turn.state.avoid.length > 0;
  const allergyUnclear =
    !toAvoid.length && (allergyAsked ? !deniesAllergy(text) : mentionsUnclearAllergy(text, someKnown));
  const state: schema.ConversationState = {
    // Whatever happens next, this preview cannot be confirmed by a later message.
    pending: null,
    replacement: null,
    cancellation: null,
    spendingLimit: spendingLimit(text) ?? turn.state.spendingLimit,
    avoid: [...new Set([...turn.state.avoid, ...toAvoid])],
    allergyAsked: allergyUnclear,
    offered: [],
    seen: turn.state.seen ?? [],
  };
  const allergies = [...new Set([...turn.profile.allergens, ...state.avoid])];
  const lookups = new Lookups(text);
  const offeredBefore = turn.state.offered;
  const messages: Message[] = [{ role: "user", text: turn.text }];
  const calls: CallReport[] = [];
  return {
    turn,
    text,
    lang,
    limits,
    now,
    /** The preview or question that waited for a yes, unless it is too old. */
    pending,
    replacement,
    cancellation,
    /** Genie asked about replacing the cart, however long ago. */
    askedToReplace: Boolean(asked),
    allNames,
    /** The dishes that the user names in this message. */
    requested,
    allergyUnclear,
    /** Of the profile and of this chat. */
    allergies,
    /** What the next message will know. */
    state,
    /** The dishes of Genie's last reply. */
    offeredBefore,
    picking: isPick(text),
    recentlyAsked: [
      text,
      // "Yes" to Genie's question "Shall I cancel it?" counts when the request before it was to cancel.
      ...(isConsent(turn.text) ? earlier.slice(-1).map(readable) : []),
    ],
    lookups,
    /** This message as the model sees it, step by step. */
    messages,
    calls,
  };
}
export type TurnContext = ReturnType<typeof readTurn>;
