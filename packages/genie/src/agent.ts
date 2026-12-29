import { readTurn } from "./turn/context.ts";
import { endings } from "./turn/endings.ts";
import { findNamedRestaurant } from "./turn/named-restaurant.ts";
import { replyChecks } from "./turn/reply-checks.ts";
import { toolLog } from "./turn/tool-log.ts";
import type { Turn, TurnResult } from "./turn/types.ts";
import { answerWithModel } from "./turn/with-model.ts";
import { answerWithoutModel } from "./turn/without-model.ts";

export { type AgentLimits, DEFAULT_LIMITS, type Turn, type TurnResult } from "./turn/types.ts";

/**
 * Answers one user message. The model chooses tools and words. Code decides everything that must not depend on a
 * model: it holds the confirmation id, recognises consent, and applies the user's limits to every tool call.
 */
export async function runTurn(turn: Turn): Promise<TurnResult> {
  const c = readTurn(turn);
  const log = toolLog(turn.tools, turn.emit ?? (() => {}));
  const checks = replyChecks(c, log);
  const parts = { c, log, checks, end: endings(c, log, checks) };
  const answered = await answerWithoutModel(parts);
  if (answered) return answered;
  const named = await findNamedRestaurant(parts);
  return "outcome" in named ? named : answerWithModel(parts, named);
}
