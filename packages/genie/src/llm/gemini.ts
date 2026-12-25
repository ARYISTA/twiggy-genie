import { randomUUID } from "node:crypto";
import { z } from "zod";
import { postForEvents } from "./http.ts";
import {
  LlmError,
  type LlmErrorKind,
  type LlmEvent,
  type LlmProvider,
  type LlmRequest,
  type Message,
  type ToolCall,
} from "./types.ts";

/** Google routes gemini-2.5-flash here since 2026-12-01, so this names the model that really answers. */
export const GEMINI_MODEL = "gemini-3.5-flash-lite";
const NAME = "gemini";

export type GeminiOptions = { apiKey: string; model?: string; baseUrl?: string; timeoutMs?: number };

// Loose, because parts must go back exactly as they came, including fields this adapter does not know.
const partSchema = z.looseObject({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().optional(),
  functionCall: z
    .looseObject({ id: z.string().optional(), name: z.string(), args: z.unknown().optional() })
    .optional(),
});
type Part = z.infer<typeof partSchema>;
const chunkSchema = z.object({
  modelVersion: z.string().optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
  candidates: z
    .array(
      z.object({
        content: z.object({ parts: z.array(partSchema).default([]) }).optional(),
        finishReason: z.string().optional(),
      }),
    )
    .default([]),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().default(0),
      candidatesTokenCount: z.number().default(0),
      thoughtsTokenCount: z.number().default(0),
      cachedContentTokenCount: z.number().default(0),
    })
    .optional(),
});

/** Gemini requires a signature on tool calls. Calls made by another provider have none, so they carry this marker. */
const FOREIGN_CALL = "skip_thought_signature_validator";

function toContents(messages: readonly Message[]) {
  const contents: { role: "user" | "model"; parts: unknown[] }[] = [];
  for (const m of messages) {
    const role = m.role === "assistant" ? "model" : "user";
    let parts: unknown[];
    if (m.role === "user") parts = [{ text: m.text }];
    else if (m.role === "tool") {
      const response = m.isError ? { error: m.result } : { result: m.result };
      parts = [{ functionResponse: { id: m.callId, name: m.name, response } }];
    } else if (m.native?.provider === NAME) parts = m.native.data as unknown[];
    else {
      parts = m.toolCalls.map((c, i) => ({
        functionCall: { id: c.id, name: c.name, args: c.arguments },
        ...(i === 0 && { thoughtSignature: FOREIGN_CALL }),
      }));
      if (m.text) parts.unshift({ text: m.text });
    }
    if (!parts.length) continue;
    const last = contents.at(-1);
    // All results of one step belong together, and roles must alternate.
    if (last?.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  }
  return contents;
}

function readError(body: string): { kind?: LlmErrorKind; retryAfterMs?: number } {
  const delay = /"retryDelay":\s*"([\d.]+)s"/.exec(body)?.[1];
  return {
    ...(/API key not valid|API_KEY_INVALID/i.test(body) && { kind: "auth" as const }),
    ...(/PerDay/i.test(body) && { kind: "quota_exhausted" as const }),
    ...(delay && { retryAfterMs: Number(delay) * 1000 }),
  };
}

/** Joins streamed text parts. Signed parts stay separate so that each signature keeps its place. */
function append(parts: Part[], part: Part) {
  const last = parts.at(-1);
  const plain = (p: Part) => p.text !== undefined && !p.functionCall && !p.thoughtSignature;
  if (last && plain(last) && plain(part) && Boolean(last.thought) === Boolean(part.thought)) {
    last.text! += part.text!;
  } else parts.push({ ...part });
}

/** Google's Gemini API, `streamGenerateContent`. */
export function geminiProvider(options: GeminiOptions): LlmProvider {
  const { apiKey, model = GEMINI_MODEL, baseUrl = "https://generativelanguage.googleapis.com" } = options;
  return {
    name: NAME,
    model,
    async *stream(request: LlmRequest): AsyncGenerator<LlmEvent> {
      const started = performance.now();
      const parts: Part[] = [];
      let text = "";
      let firstTokenMs: number | null = null;
      let finishReason: string | null = null;
      let servedModel: string | null = null;
      let usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

      const events = postForEvents({
        provider: NAME,
        url: `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
        // A header, not a URL parameter, so that the key cannot end up in a log of URLs.
        headers: { "x-goog-api-key": apiKey },
        secret: apiKey,
        timeoutMs: options.timeoutMs ?? 45_000,
        signal: request.signal,
        readError,
        body: {
          systemInstruction: { parts: [{ text: request.system }] },
          contents: toContents(request.messages),
          ...(request.tools.length && {
            tools: [
              {
                functionDeclarations: request.tools.map((t) => ({
                  name: t.name,
                  description: t.description,
                  parametersJsonSchema: t.inputSchema,
                })),
              },
            ],
          }),
          generationConfig: { maxOutputTokens: request.maxOutputTokens },
        },
      });
      for await (const event of events) {
        const parsed = chunkSchema.safeParse(event);
        if (!parsed.success) throw new LlmError(NAME, "bad_response", "An event has an unexpected shape.");
        const chunk = parsed.data;
        servedModel = chunk.modelVersion ?? servedModel;
        if (chunk.promptFeedback?.blockReason) finishReason = "SAFETY";
        if (chunk.usageMetadata) {
          const u = chunk.usageMetadata;
          usage = {
            inputTokens: u.promptTokenCount,
            outputTokens: u.candidatesTokenCount + u.thoughtsTokenCount,
            cachedTokens: u.cachedContentTokenCount,
          };
        }
        const candidate = chunk.candidates[0];
        finishReason = candidate?.finishReason ?? finishReason;
        for (const part of candidate?.content?.parts ?? []) {
          firstTokenMs ??= performance.now() - started;
          append(parts, part);
          if (part.text && !part.thought) {
            text += part.text;
            yield { type: "text", delta: part.text };
          }
        }
      }
      if (!finishReason)
        throw new LlmError(NAME, "unavailable", "The answer stopped before it was complete.");
      const stopped = finishReason === "STOP";
      if (!stopped && /FUNCTION_CALL|TOOL_CALL|SIGNATURE|OTHER/.test(finishReason)) {
        throw new LlmError(NAME, "bad_response", `The model stopped with ${finishReason}.`);
      }
      const toolCalls: ToolCall[] = stopped
        ? parts.flatMap((p) => {
            if (!p.functionCall) return [];
            p.functionCall.id ??= randomUUID();
            return [
              { id: p.functionCall.id, name: p.functionCall.name, arguments: p.functionCall.args ?? {} },
            ];
          })
        : [];
      yield {
        type: "finish",
        message: {
          role: "assistant",
          text,
          toolCalls,
          ...(stopped && { native: { provider: NAME, data: parts } }),
        },
        stop: stopped
          ? toolCalls.length
            ? "tool_calls"
            : "complete"
          : finishReason === "MAX_TOKENS"
            ? "length"
            : "blocked",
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
