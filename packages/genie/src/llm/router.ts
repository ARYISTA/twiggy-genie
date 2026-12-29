import { type BreakerSettings, type BreakerState, createBreaker } from "./breaker.ts";
import { type CallReport, isUnusable, LlmError, type LlmErrorKind, type LlmProvider } from "./types.ts";

/** One model call, or one try of it. It never holds text, tool arguments, user ids or a provider's own error message. */
export type CallRecord = {
  event: "llm_call";
  provider: string;
  model: string;
  ok: boolean;
  ms: number;
  /** Repeats at this provider, before it answered or was given up. */
  retries: number;
  /** After this call. */
  circuit: BreakerState;
  input_tokens?: number;
  output_tokens?: number;
  cached_tokens?: number;
  error?: LlmErrorKind;
  status?: number;
  /** A wrong key or request does not get better by waiting: someone has to look at it. */
  permanent?: boolean;
  /** This server's own request limit was reached, and the provider was not asked. */
  own_limit?: boolean;
  /** Set when this provider answered in place of another. */
  fallback_from?: string;
  fallback_reason?: LlmErrorKind | "circuit_open";
};
export type ProviderHealth = {
  provider: string;
  model: string;
  circuit: BreakerState;
  calls: number;
  failures: number;
  retries: number;
  /** How often it answered in place of another provider. */
  fallbacks: number;
  average_ms: number | null;
  input_tokens: number;
  output_tokens: number;
  last_error: { kind: LlmErrorKind; at: string } | null;
};
export type RoutedProvider = LlmProvider & { health(): ProviderHealth[] };

/** Failures of the request or the answer, not of the provider's service. */
const NOT_ITS_HEALTH = new Set<LlmErrorKind>(["bad_request", "bad_response"]);

/**
 * Asks the first provider, and the next one when it cannot answer. Only the model call is repeated. Tools that already
 * ran are in the messages with their results, so no action is repeated.
 *
 * Within one user message, a provider that failed is not asked again before the others: the answer comes sooner, and one
 * model finishes what it began.
 */
export function withFallback(
  providers: readonly [LlmProvider, ...LlmProvider[]],
  {
    breaker = { failures: 3, recoveryMs: 30_000 },
    record = () => {},
  }: { breaker?: BreakerSettings; record?: (call: CallRecord) => void } = {},
): RoutedProvider {
  const routes = providers.map((provider) => ({
    provider,
    breaker: createBreaker(breaker),
    calls: 0,
    failures: 0,
    retries: 0,
    fallbacks: 0,
    ms: 0,
    inputTokens: 0,
    outputTokens: 0,
    lastError: null as ProviderHealth["last_error"],
  }));
  type Route = (typeof routes)[number];
  const first = routes[0]!;

  function failed(route: Route, error: LlmError, ms: number, ended: boolean) {
    // Reaching our own limit says nothing about the provider, and neither does a turn that ran out of time.
    if (ended || error.own || NOT_ITS_HEALTH.has(error.kind)) route.breaker.released();
    else route.breaker.failed(error);
    route.failures++;
    route.retries += error.retries;
    route.lastError = { kind: error.kind, at: new Date().toISOString() };
    record({
      event: "llm_call",
      provider: route.provider.name,
      model: route.provider.model,
      ok: false,
      ms: Math.round(ms),
      retries: error.retries,
      circuit: route.breaker.state(),
      error: error.kind,
      ...(error.status !== null && { status: error.status }),
      ...(["auth", "bad_request"].includes(error.kind) && { permanent: true }),
      ...(error.own && { own_limit: true }),
    });
  }
  function answered(route: Route, report: CallReport, instead: CallRecord["fallback_reason"] | null) {
    route.breaker.succeeded();
    route.calls++;
    route.retries += report.retries ?? 0;
    route.ms += report.latencyMs;
    route.inputTokens += report.inputTokens;
    route.outputTokens += report.outputTokens;
    if (instead) route.fallbacks++;
    record({
      event: "llm_call",
      provider: route.provider.name,
      model: route.provider.model,
      ok: true,
      ms: Math.round(report.latencyMs),
      retries: report.retries ?? 0,
      circuit: route.breaker.state(),
      input_tokens: report.inputTokens,
      output_tokens: report.outputTokens,
      ...(report.cachedTokens && { cached_tokens: report.cachedTokens }),
      ...(instead && { fallback_from: first.provider.name, fallback_reason: instead }),
    });
  }

  return {
    name: first.provider.name,
    model: first.provider.model,
    health: () =>
      routes.map((r) => ({
        provider: r.provider.name,
        model: r.provider.model,
        circuit: r.breaker.state(),
        calls: r.calls,
        failures: r.failures,
        retries: r.retries,
        fallbacks: r.fallbacks,
        average_ms: r.calls ? Math.round(r.ms / r.calls) : null,
        input_tokens: r.inputTokens,
        output_tokens: r.outputTokens,
        last_error: r.lastError,
      })),
    async *stream(request) {
      const gaveUp = request.gaveUp ?? new Map<string, LlmErrorKind | "circuit_open">();
      const isLater = (r: Route) => Number(gaveUp.has(r.provider.name));
      const order = [...routes].sort((a, b) => isLater(a) - isLater(b));
      let last: LlmError | null = null;
      let started = false;
      for (const route of order) {
        const { name } = route.provider;
        if (!route.breaker.take()) {
          gaveUp.set(name, gaveUp.get(name) ?? "circuit_open");
          last ??= new LlmError(
            name,
            "unavailable",
            "It failed several times and is left alone for a while.",
          );
          continue;
        }
        // What another provider had begun to say must not be joined with this answer.
        if (started) yield { type: "restart", reason: last?.kind ?? "unavailable" };
        started = false;
        const begun = performance.now();
        let settled = false;
        try {
          for await (const event of route.provider.stream(request)) {
            started = true;
            if (event.type === "finish") {
              if (isUnusable(event)) {
                throw new LlmError(name, "bad_response", `The model gave no usable answer (${event.stop}).`);
              }
              settled = true;
              answered(
                route,
                event.report,
                route === first ? null : (gaveUp.get(first.provider.name) ?? null),
              );
            }
            yield event;
          }
          if (settled) return;
          throw new LlmError(name, "bad_response", "The answer ended without a result.");
        } catch (error) {
          if (!(error instanceof LlmError)) throw error;
          settled = true;
          const ended = request.signal?.aborted ?? false;
          failed(route, error, performance.now() - begun, ended);
          if (ended) throw error;
          gaveUp.set(name, error.kind);
          last = error;
        } finally {
          // The caller stopped listening, or something unexpected happened. The next request may then try again.
          if (!settled) route.breaker.released();
        }
      }
      throw last!;
    },
  };
}
