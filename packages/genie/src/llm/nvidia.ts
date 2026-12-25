import { randomUUID } from "node:crypto";
import { z } from "zod";
import { postForEvents } from "./http.ts";
import { LlmError, type LlmEvent, type LlmProvider, type LlmRequest, type Message } from "./types.ts";

export const NVIDIA_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";
const NAME = "nvidia";

export type NvidiaOptions = {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  /** Lets the model reason before it answers. Slower, and reasoning counts towards the token limit. */
  thinking?: boolean;
};

// Only the fields this adapter reads. Reasoning text arrives in other fields and is dropped here.
const chunkSchema = z.object({
  model: z.string().nullish(),
  error: z.object({ message: z.string() }).nullish(),
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullish(),
            tool_calls: z
              .array(
                z.object({
                  index: z.number().int().default(0),
                  id: z.string().nullish(),
                  function: z
                    .object({ name: z.string().nullish(), arguments: z.string().nullish() })
                    .nullish(),
                }),
              )
              .nullish(),
          })
          .nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .default([]),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number().nullish() }).nullish(),
});

function toChatMessage(m: Message) {
  if (m.role === "user") return { role: "user", content: m.text };
  if (m.role === "tool") return { role: "tool", tool_call_id: m.callId, content: JSON.stringify(m.result) };
  return {
    role: "assistant",
    content: m.text,
    ...(m.toolCalls.length && {
      tool_calls: m.toolCalls.map((c) => ({
        id: c.id,
        type: "function",
        function: { name: c.name, arguments: JSON.stringify(c.arguments) },
      })),
    }),
  };
}

function parseArguments(text: string): unknown {
  try {
    return text.trim() ? JSON.parse(text) : {};
  } catch {
    return text; // The agent refuses arguments that are not an object and tells the model why.
  }
}

/** NVIDIA NIM's OpenAI-compatible chat completions. */
export function nvidiaProvider(options: NvidiaOptions): LlmProvider {
  const { apiKey, model = NVIDIA_MODEL, baseUrl = "https://integrate.api.nvidia.com/v1" } = options;
  return {
    name: NAME,
    model,
    async *stream(request: LlmRequest): AsyncGenerator<LlmEvent> {
      const started = performance.now();
      const calls = new Map<number, { id: string; name: string; arguments: string }>();
      let text = "";
      let firstTokenMs: number | null = null;
      let finishReason: string | null = null;
      let servedModel: string | null = null;
      let usage = { inputTokens: 0, outputTokens: 0 };

      const events = postForEvents({
        provider: NAME,
        url: `${baseUrl}/chat/completions`,
        headers: { authorization: `Bearer ${apiKey}` },
        secret: apiKey,
        timeoutMs: options.timeoutMs ?? 45_000,
        signal: request.signal,
        readError: (body) =>
          /credit|quota/i.test(body)
            ? { kind: "quota_exhausted" }
            : // NVIDIA answers with HTTP 400 while a model is being restarted.
              /DEGRADED function|cannot be invoked/i.test(body)
              ? { kind: "unavailable" }
              : {},
        body: {
          model,
          messages: [{ role: "system", content: request.system }, ...request.messages.map(toChatMessage)],
          ...(request.tools.length && {
            tools: request.tools.map((t) => ({
              type: "function",
              function: { name: t.name, description: t.description, parameters: t.inputSchema },
            })),
            tool_choice: "auto",
          }),
          max_tokens: request.maxOutputTokens,
          temperature: 0.2,
          stream: true,
          stream_options: { include_usage: true },
          chat_template_kwargs: { enable_thinking: options.thinking ?? false },
        },
      });
      for await (const event of events) {
        const parsed = chunkSchema.safeParse(event);
        if (!parsed.success) throw new LlmError(NAME, "bad_response", "An event has an unexpected shape.");
        const chunk = parsed.data;
        if (chunk.error) throw new LlmError(NAME, "unavailable", chunk.error.message.slice(0, 300));
        servedModel = chunk.model ?? servedModel;
        if (chunk.usage) {
          usage = {
            inputTokens: chunk.usage.prompt_tokens,
            outputTokens: chunk.usage.completion_tokens ?? 0,
          };
        }
        const choice = chunk.choices[0];
        if (!choice) continue;
        finishReason = choice.finish_reason ?? finishReason;
        for (const part of choice.delta?.tool_calls ?? []) {
          firstTokenMs ??= performance.now() - started;
          const call = calls.get(part.index) ?? { id: "", name: "", arguments: "" };
          call.id ||= part.id ?? "";
          call.name ||= part.function?.name ?? "";
          call.arguments += part.function?.arguments ?? "";
          calls.set(part.index, call);
        }
        if (choice.delta?.content) {
          firstTokenMs ??= performance.now() - started;
          text += choice.delta.content;
          yield { type: "text", delta: choice.delta.content };
        }
      }
      // A stream that stops early must not be treated as a finished answer or a complete tool call.
      if (!finishReason)
        throw new LlmError(NAME, "unavailable", "The answer stopped before it was complete.");
      const cutOff = finishReason === "length";
      const toolCalls = cutOff
        ? []
        : [...calls.values()].map((c) => ({
            id: c.id || randomUUID(),
            name: c.name,
            arguments: parseArguments(c.arguments),
          }));
      yield {
        type: "finish",
        message: { role: "assistant", text, toolCalls },
        stop: cutOff
          ? "length"
          : finishReason === "content_filter"
            ? "blocked"
            : toolCalls.length
              ? "tool_calls"
              : "complete",
        report: {
          provider: NAME,
          model,
          servedModel,
          latencyMs: performance.now() - started,
          firstTokenMs,
          ...usage,
        },
      };
    },
  };
}
