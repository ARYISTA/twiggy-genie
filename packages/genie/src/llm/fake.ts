import type { LlmError, LlmEvent, LlmProvider, LlmRequest, ToolCall } from "./types.ts";

export type FakeAnswer = { text?: string; calls?: { name: string; arguments?: unknown }[] } | LlmError;
export type FakeStep = FakeAnswer | ((request: LlmRequest) => FakeAnswer);

/** Plays back a fixed script, one step per call, so that agent tests need no network and always behave the same. */
export function fakeProvider(script: FakeStep[], name = "fake"): LlmProvider & { requests: LlmRequest[] } {
  const steps = [...script];
  const requests: LlmRequest[] = [];
  let id = 0;
  return {
    name,
    model: "scripted",
    requests,
    // eslint-disable-next-line @typescript-eslint/require-await -- the interface is asynchronous
    async *stream(request): AsyncGenerator<LlmEvent> {
      const { signal: _, ...rest } = request;
      requests.push(structuredClone(rest));
      const step = steps.shift();
      if (!step) throw new Error("The fake provider's script has no steps left.");
      const answer = typeof step === "function" ? step(request) : step;
      if (answer instanceof Error) throw answer;
      const text = answer.text ?? "";
      for (const word of text.split(/(?<= )/)) if (word) yield { type: "text", delta: word };
      const toolCalls: ToolCall[] = (answer.calls ?? []).map((c) => ({
        id: `${name}-${++id}`,
        name: c.name,
        arguments: c.arguments ?? {},
      }));
      yield {
        type: "finish",
        message: { role: "assistant", text, toolCalls },
        stop: toolCalls.length ? "tool_calls" : "complete",
        report: {
          provider: name,
          model: "scripted",
          servedModel: null,
          latencyMs: 0,
          firstTokenMs: 0,
          inputTokens: 0,
          outputTokens: 0,
        },
      };
    },
  };
}
