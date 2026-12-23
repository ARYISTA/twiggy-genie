// The only LLM interface the agent knows. Everything specific to one provider stays inside its adapter.

export type ToolDefinition = { name: string; description: string; inputSchema: Record<string, unknown> };
/** `arguments` comes from a model: it may be anything, including text that was not valid JSON. */
export type ToolCall = { id: string; name: string; arguments: unknown };

export type AssistantMessage = {
  role: "assistant";
  text: string;
  toolCalls: ToolCall[];
  /** The provider's own form of this message, for providers that need it back unchanged. Others ignore it. */
  native?: { provider: string; data: unknown };
};
export type Message =
  | { role: "user"; text: string }
  | AssistantMessage
  | { role: "tool"; callId: string; name: string; result: unknown; isError: boolean };

export type LlmRequest = {
  system: string;
  messages: readonly Message[];
  tools: readonly ToolDefinition[];
  maxOutputTokens: number;
  signal?: AbortSignal;
};

export type CallReport = {
  provider: string;
  /** The model that was asked for. */
  model: string;
  /** The model that the provider says it used. */
  servedModel: string | null;
  latencyMs: number;
  firstTokenMs: number | null;
  inputTokens: number;
  /** Includes reasoning tokens, which providers bill as output. */
  outputTokens: number;
};

export type LlmEvent =
  | { type: "text"; delta: string }
  /** The call starts again, so text received so far must be dropped. */
  | { type: "restart"; reason: string }
  | {
      type: "finish";
      message: AssistantMessage;
      stop: "complete" | "tool_calls" | "length" | "blocked";
      report: CallReport;
    };

/**
 * One model at one provider. A provider only returns requests to call tools. It never runs them, so repeating a call or
 * moving it to another provider cannot repeat an action.
 */
export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  /** Always ends with exactly one `finish`, or throws an `LlmError`. */
  stream(request: LlmRequest): AsyncIterable<LlmEvent>;
}

export type LlmErrorKind =
  | "auth"
  /** Too many requests for now. Waiting helps. */
  | "rate_limited"
  /** A daily or total allowance is used up. Waiting a few seconds does not help. */
  | "quota_exhausted"
  | "timeout"
  | "unavailable"
  | "bad_request"
  | "bad_response";

export class LlmError extends Error {
  readonly provider: string;
  readonly kind: LlmErrorKind;
  readonly retryAfterMs: number | null;
  constructor(provider: string, kind: LlmErrorKind, message: string, retryAfterMs: number | null = null) {
    super(`${provider}: ${message}`);
    this.provider = provider;
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
  get temporary() {
    return this.kind === "rate_limited" || this.kind === "timeout" || this.kind === "unavailable";
  }
}
