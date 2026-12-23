import { z } from "zod";
import { GEMINI_MODEL, geminiProvider } from "./gemini.ts";
import { type Limits, withFallback, withLimits } from "./limits.ts";
import { NVIDIA_MODEL, nvidiaProvider } from "./nvidia.ts";
import type { LlmProvider } from "./types.ts";

export const PROVIDERS = ["nvidia", "gemini"] as const;
export type ProviderName = (typeof PROVIDERS)[number];
const blank = (v: unknown) => (v === "" ? undefined : v);
const provider = z.preprocess(blank, z.enum(PROVIDERS).optional());
const key = z.preprocess(blank, z.string().optional());
const count = (fallback: number) => z.preprocess(blank, z.coerce.number().int().positive().default(fallback));

export const llmConfigSchema = z.object({
  LLM_PROVIDER: provider,
  LLM_FALLBACK_PROVIDER: provider,
  NVIDIA_API_KEY: key,
  NVIDIA_MODEL: z.preprocess(blank, z.string().default(NVIDIA_MODEL)),
  NVIDIA_THINKING: z.preprocess(blank, z.stringbool().default(false)),
  GEMINI_API_KEY: key,
  GEMINI_MODEL: z.preprocess(blank, z.string().default(GEMINI_MODEL)),
  LLM_REQUESTS_PER_MINUTE: count(10),
  LLM_REQUESTS_PER_DAY: count(500),
  LLM_TIMEOUT_SECONDS: count(45),
});
export type LlmConfig = z.infer<typeof llmConfigSchema>;

/** One provider without any limits. Use `createProvider` unless the caller adds its own. */
export function createAdapter(name: ProviderName, c: LlmConfig): LlmProvider {
  const timeoutMs = c.LLM_TIMEOUT_SECONDS * 1000;
  const apiKey = name === "nvidia" ? c.NVIDIA_API_KEY : c.GEMINI_API_KEY;
  if (!apiKey) throw new Error(`Set ${name.toUpperCase()}_API_KEY to use ${name}.`);
  return name === "nvidia"
    ? nvidiaProvider({ apiKey, model: c.NVIDIA_MODEL, thinking: c.NVIDIA_THINKING, timeoutMs })
    : geminiProvider({ apiKey, model: c.GEMINI_MODEL, timeoutMs });
}

/** Creates one provider. Its limits and key come from the configuration. */
export function createProvider(name: ProviderName, c: LlmConfig, limits: Partial<Limits> = {}): LlmProvider {
  return withLimits(createAdapter(name, c), {
    requestsPerMinute: c.LLM_REQUESTS_PER_MINUTE,
    requestsPerDay: c.LLM_REQUESTS_PER_DAY,
    retries: 1,
    maxWaitMs: 10_000,
    ...limits,
  });
}

/** The provider for the running server, or null when none is configured. Fallback is off unless it is set. */
export function providerFromConfig(c: LlmConfig): LlmProvider | null {
  if (!c.LLM_PROVIDER) return null;
  const main = createProvider(c.LLM_PROVIDER, c);
  const other = c.LLM_FALLBACK_PROVIDER;
  return other && other !== c.LLM_PROVIDER ? withFallback([main, createProvider(other, c)]) : main;
}
