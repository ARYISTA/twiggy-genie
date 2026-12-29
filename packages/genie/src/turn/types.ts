import type { Cart, GenieEvent, TraceEntry } from "@twiggy/contracts";
import type { schema } from "@twiggy/commerce";
import type { CallReport, LlmError, LlmProvider, Message } from "../llm/types.ts";
import type { AgentProfile } from "../prompt.ts";
import type { ToolSession } from "../tools.ts";

export type AgentLimits = {
  maxSteps: number;
  maxOutputTokens: number;
  /** For one model call, estimated before it is sent. */
  maxInputTokens: number;
  turnTimeoutMs: number;
};
export const DEFAULT_LIMITS: AgentLimits = {
  maxSteps: 8,
  maxOutputTokens: 1024,
  maxInputTokens: 12_000,
  turnTimeoutMs: 120_000,
};

export type Turn = {
  provider: LlmProvider;
  tools: ToolSession;
  profile: AgentProfile;
  history: readonly Message[];
  /** What was said and done before `history`, for the model only. */
  summary?: string;
  state: schema.ConversationState;
  text: string;
  limits?: AgentLimits;
  /** The time by the server's clock. */
  now?: Date;
  emit?: (event: GenieEvent) => void;
  /** Every dish on Twiggy by id, without its size, to recognise the dishes that the user asks for. */
  dishNames?: ReadonlyMap<string, string>;
  /** Empties the user's cart in one step, through the commerce service. MCP has no tool for it. */
  clearCart?: () => Promise<Cart>;
};
export type Outcome = Extract<GenieEvent, { type: "done" }>["outcome"];
export type TurnResult = {
  outcome: Outcome;
  reply: string;
  state: schema.ConversationState;
  messages: Message[];
  trace: TraceEntry[];
  calls: CallReport[];
  /** Set when the outcome is `model_failed`. */
  failure: LlmError | null;
};
