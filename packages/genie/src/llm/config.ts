import { z } from "zod";
import { GEMINI_MODEL, geminiProvider } from "./gemini.ts";
import { type Limits, withLimits } from "./limits.ts";
import { NVIDIA_MODEL, nvidiaProvider } from "./nvidia.ts";
import { type CallRecord, type RoutedProvider, withFallback } from "./router.ts";
import type { LlmProvider } from "./types.ts";

export const PROVIDERS = ["nvidia", "gemini"] as const;
export type ProviderName = (typeof PROVIDERS)[number];
const blank = (v: unknown) => (v === "" ? undefined : v);
const provider = z.preprocess(blank, z.enum(PROVIDERS).optional());
const key = z.preprocess(blank, z.string().optional());
const whole = z.coerce.number().int();
const count = (fallback: number) => z.preprocess(blank, whole.positive().default(fallback));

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
  /** For both providers, unless one has its own. */
  LLM_TIMEOUT_SECONDS: count(45),
  NVIDIA_TIMEOUT_SECONDS: z.preprocess(blank, whole.positive().optional()),
  GEMINI_TIMEOUT_SECONDS: z.preprocess(blank, whole.positive().optional()),
  LLM_RETRIES: z.preprocess(blank, whole.min(0).max(5).default(1)),
  LLM_BREAKER_FAILURES: count(3),
  LLM_BREAKER_RECOVERY_SECONDS: count(30),
});
export type LlmConfig = z.infer<typeof llmConfigSchema>;

const keyOf = (name: ProviderName, c: LlmConfig) => (name === "nvidia" ? c.NVIDIA_API_KEY : c.GEMINI_API_KEY);

/** One provider without any limits. Use `createProvider` unless the caller adds its own. */
export function createAdapter(name: ProviderName, c: LlmConfig): LlmProvider {
  const own = name === "nvidia" ? c.NVIDIA_TIMEOUT_SECONDS : c.GEMINI_TIMEOUT_SECONDS;
  const timeoutMs = (own ?? c.LLM_TIMEOUT_SECONDS) * 1000;
  const apiKey = keyOf(name, c);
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
    retries: c.LLM_RETRIES,
    maxWaitMs: 10_000,
    ...limits,
  });
}

/** With another provider ready, a longer wait helps nobody. */
const WAIT_BEFORE_FALLBACK_MS = 2000;

/**
 * The provider for the running server, or null when none is configured. Another one is used only when
 * `LLM_FALLBACK_PROVIDER` names it. If only its key is missing, the server still starts, and says so.
 */
export function providerFromConfig(
  c: LlmConfig,
  {
    record,
    warn = console.warn,
  }: { record?: (call: CallRecord) => void; warn?: (text: string) => void } = {},
): RoutedProvider | null {
  const main = c.LLM_PROVIDER;
  if (!main) return null;
  let other = c.LLM_FALLBACK_PROVIDER === main ? undefined : c.LLM_FALLBACK_PROVIDER;
  if (other && !keyOf(other, c)) {
    warn(
      `LLM_FALLBACK_PROVIDER is ${other}, but ${other.toUpperCase()}_API_KEY is not set. There is no fallback.`,
    );
    other = undefined;
  }
  const settings = {
    breaker: { failures: c.LLM_BREAKER_FAILURES, recoveryMs: c.LLM_BREAKER_RECOVERY_SECONDS * 1000 },
    ...(record && { record }),
  };
  if (!other) return withFallback([createProvider(main, c)], settings);
  const quick = { maxWaitMs: WAIT_BEFORE_FALLBACK_MS, retryTimeouts: false };
  return withFallback([createProvider(main, c, quick), createProvider(other, c)], settings);
}
