import { LlmError, type LlmErrorKind } from "./types.ts";

type Post = {
  provider: string;
  url: string;
  headers: Record<string, string>;
  /** The API key. It is removed from everything that comes back, because error messages are logged. */
  secret: string;
  body: unknown;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  /** Lets an adapter read its provider's own error format. */
  readError?: (body: string) => { kind?: LlmErrorKind; retryAfterMs?: number };
};

const KIND_BY_STATUS: Record<number, LlmErrorKind> = {
  401: "auth",
  402: "quota_exhausted",
  403: "auth",
  408: "timeout",
  429: "rate_limited",
};

/** Seconds or a date, as HTTP allows. */
export function retryAfter(header: string | null, now = Date.now()): number | null {
  if (!header?.trim()) return null;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : null;
}

/** Sends JSON and yields the parsed `data:` lines of the event stream. Every failure becomes an `LlmError`. */
export async function* postForEvents(options: Post): AsyncGenerator<unknown> {
  const { provider, timeoutMs } = options;
  const hide = (text: string) => text.replaceAll(options.secret, "[key]");
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    const response = await fetch(options.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", ...options.headers },
      body: JSON.stringify(options.body),
      signal,
    });
    if (!response.ok) {
      const body = hide(await response.text());
      const known = options.readError?.(body) ?? {};
      throw new LlmError(
        provider,
        known.kind ??
          KIND_BY_STATUS[response.status] ??
          (response.status >= 500 ? "unavailable" : "bad_request"),
        `HTTP ${response.status} ${body.replace(/\s+/g, " ").slice(0, 300)}`,
        known.retryAfterMs ?? retryAfter(response.headers.get("retry-after")),
        { status: response.status },
      );
    }
    if (!response.body) throw new LlmError(provider, "bad_response", "The response has no body.");
    for await (const data of sseData(response.body)) {
      if (data === "[DONE]") return;
      try {
        yield JSON.parse(hide(data));
      } catch (error) {
        if (error instanceof SyntaxError)
          throw new LlmError(provider, "bad_response", "An event is not valid JSON.");
        throw error;
      }
    }
  } catch (error) {
    if (error instanceof LlmError) throw error;
    if (signal.aborted) throw new LlmError(provider, "timeout", `No complete answer within ${timeoutMs} ms.`);
    throw new LlmError(provider, "unavailable", error instanceof Error ? error.message : String(error));
  }
}

/** The payload of each server-sent event. Events may be split anywhere, even inside a character. */
export async function* sseData(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split(/\r\n|\n|\r(?!$)/);
    buffer = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      else if (line === "" && data.length) {
        yield data.join("\n");
        data = [];
      }
    }
  }
  const last = (buffer + decoder.decode()).trimEnd();
  if (last.startsWith("data:")) data.push(last.slice(5).replace(/^ /, ""));
  if (data.length) yield data.join("\n");
}
