// The only place that talks to ElevenLabs. The API key stays here: a browser gets a one-time address for one recording.
import { z } from "zod";
import {
  MAX_SPEECH_SECONDS,
  type ListenTicket,
  LISTEN_RATE,
  SPEAK_RATE,
  type Tongue,
} from "@twiggy/contracts";

/** Why speech does not work now. After `quota` and `setup`, trying again soon cannot help. */
export type VoiceProblem = "quota" | "setup" | "busy" | "down";
export class VoiceError extends Error {
  readonly problem: VoiceProblem;
  constructor(problem: VoiceProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

export type VoiceService = {
  /** Missing without a voice. Then the browser's own voice reads the replies. */
  speak?: (text: string, signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>;
  /** The address that the browser connects to, for the page's content security policy. */
  liveOrigin: string;
  listenLive: (tongue: Tongue) => Promise<ListenTicket>;
  /** One whole recording: 16-bit samples at `LISTEN_RATE`. */
  transcribe: (audio: Uint8Array<ArrayBuffer>, tongue: Tongue) => Promise<string>;
};

const DAY = 86_400_000;
const START_MS = 10_000;
const SPEAK_MS = 60_000;
/** The service hangs up a little after the browser has stopped by itself. */
const SESSION_SECONDS = MAX_SPEECH_SECONDS + 10;

const blank = (v: unknown) => (v === "" ? undefined : v);
const text = z.preprocess(blank, z.string().optional());
const id = (fallback: string) =>
  z.preprocess(
    blank,
    z
      .string()
      .regex(/^[\w-]+$/)
      .default(fallback),
  );
const count = (fallback: number) => z.preprocess(blank, z.coerce.number().int().positive().default(fallback));

export const voiceConfigSchema = z.object({
  ELEVENLABS_API_KEY: text,
  ELEVENLABS_VOICE_ID: z.preprocess(
    blank,
    z.string().regex(/^\w+$/, "Copy the id of a voice, not its name.").optional(),
  ),
  ELEVENLABS_TTS_MODEL: id("eleven_v4"),
  ELEVENLABS_LIVE_MODEL: id("scribe_v3_live"),
  ELEVENLABS_STT_MODEL: id("scribe_v3"),
  // The free plan has about 10,000 characters and 2.5 hours a month. These keep one day from using all of it.
  ELEVENLABS_CHARACTERS_PER_DAY: count(2000),
  ELEVENLABS_LISTEN_MINUTES_PER_DAY: count(30),
});
export type VoiceConfig = z.infer<typeof voiceConfigSchema>;

type Settings = {
  apiKey: string;
  voiceId?: string | undefined;
  ttsModel: string;
  liveModel: string;
  sttModel: string;
  charactersPerDay: number;
  secondsPerDay: number;
  now?: () => number;
  api?: string;
  live?: string;
};

/** Null without a key, and then the app uses only what the browser offers. */
export function voiceFromConfig(c: VoiceConfig): VoiceService | null {
  if (!c.ELEVENLABS_API_KEY) return null;
  return elevenLabs({
    apiKey: c.ELEVENLABS_API_KEY,
    voiceId: c.ELEVENLABS_VOICE_ID,
    ttsModel: c.ELEVENLABS_TTS_MODEL,
    liveModel: c.ELEVENLABS_LIVE_MODEL,
    sttModel: c.ELEVENLABS_STT_MODEL,
    charactersPerDay: c.ELEVENLABS_CHARACTERS_PER_DAY,
    secondsPerDay: c.ELEVENLABS_LISTEN_MINUTES_PER_DAY * 60,
  });
}

const errorSchema = z.object({
  detail: z.object({ code: z.string().optional(), status: z.string().optional() }),
});
function problemOf(status: number, body: string): VoiceProblem {
  let code = "";
  try {
    const { detail } = errorSchema.parse(JSON.parse(body));
    code = `${detail.code} ${detail.status}`;
  } catch {
    // The status alone must do.
  }
  if (status === 402 || /quota|credits/.test(code)) return "quota";
  if (status === 429) return "busy";
  return status >= 500 || status === 408 ? "down" : "setup";
}

/** Counts what is used in one day. In memory, like the other limits of this server. */
function allowance(most: number, now: () => number, what: string) {
  let since = now();
  let used = 0;
  return (amount: number) => {
    if (now() - since >= DAY) {
      since = now();
      used = 0;
    }
    if (used + amount > most)
      throw new VoiceError("quota", `This server's own daily limit for ${what} is reached.`);
    used += amount;
  };
}

export function elevenLabs({
  apiKey,
  voiceId,
  ttsModel,
  liveModel,
  sttModel,
  charactersPerDay,
  secondsPerDay,
  now = Date.now,
  api = "https://api.elevenlabs.io",
  live = "wss://api.elevenlabs.io",
}: Settings): VoiceService {
  const takeCharacters = allowance(charactersPerDay, now, "spoken text");
  const takeSeconds = allowance(secondsPerDay, now, "listening");

  /** Sent once. A repeated request could be paid for twice. */
  async function post(
    path: string,
    body: string | FormData | null,
    headers: object = {},
    signal?: AbortSignal,
    ms = START_MS,
  ) {
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(), ms);
    try {
      const response = await fetch(`${api}${path}`, {
        method: "POST",
        headers: { "xi-api-key": apiKey, ...headers },
        body,
        signal: signal ? AbortSignal.any([signal, late.signal]) : late.signal,
      });
      if (response.ok) return response;
      const said = (await response.text()).replaceAll(apiKey, "[key]").replace(/\s+/g, " ").slice(0, 300);
      throw new VoiceError(problemOf(response.status, said), `ElevenLabs: HTTP ${response.status} ${said}`);
    } catch (error) {
      if (error instanceof VoiceError) throw error;
      const why = late.signal.aborted ? `no answer within ${ms} ms` : "no connection";
      throw new VoiceError("down", `ElevenLabs: ${why}.`);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ...(voiceId && {
      async speak(said: string, signal: AbortSignal) {
        takeCharacters(said.length);
        const response = await post(
          `/v1/text-to-speech/${voiceId}/stream?output_format=pcm_${SPEAK_RATE}`,
          JSON.stringify({ text: said, model_id: ttsModel }),
          { "content-type": "application/json" },
          AbortSignal.any([signal, AbortSignal.timeout(SPEAK_MS)]),
        );
        if (!response.body) throw new VoiceError("down", "ElevenLabs: the answer has no sound.");
        return response.body;
      },
    }),
    liveOrigin: live,
    async listenLive(tongue) {
      // The real length is known only to the browser, so the longest one counts.
      takeSeconds(MAX_SPEECH_SECONDS);
      const response = await post(
        `/v1/single-use-token/realtime_scribe?max_session_duration_seconds=${SESSION_SECONDS}`,
        null,
      );
      const parsed = z
        .object({ token: z.string().min(1) })
        .safeParse(await response.json().catch(() => null));
      if (!parsed.success) throw new VoiceError("down", "ElevenLabs: the answer has no token.");
      const query = new URLSearchParams({
        model_id: liveModel,
        audio_format: `pcm_${LISTEN_RATE}`,
        // The service closes a segment at each pause, and the browser collects the segments.
        commit_strategy: "vad",
        vad_silence_threshold_secs: "1",
        // Mixed sentences need the model to follow each switch. The other two have one main language.
        ...(tongue === "hinglish"
          ? { multilang_mode: "true" }
          : { language_code: tongue === "hindi" ? "hi" : "en" }),
        ...(tongue === "hindi" && { secondary_languages: "en" }),
        token: parsed.data.token,
      });
      return {
        url: `${live}/v1/speech-to-text/realtime?${query.toString()}`,
        max_seconds: MAX_SPEECH_SECONDS,
      };
    },
    async transcribe(audio, tongue) {
      const seconds = audio.byteLength / 2 / LISTEN_RATE;
      takeSeconds(Math.ceil(seconds));
      const form = new FormData();
      form.set("model_id", sttModel);
      form.set("file", new Blob([audio]), "speech.pcm");
      form.set("file_format", "pcm_s16le_16");
      form.set("tag_audio_events", "false");
      form.set("language_code", tongue === "english" ? "en" : "hi");
      if (tongue !== "english") form.set("secondary_language_codes", "en");
      const response = await post("/v1/speech-to-text", form, {}, undefined, 30_000);
      const parsed = z.object({ text: z.string() }).safeParse(await response.json().catch(() => null));
      if (!parsed.success) throw new VoiceError("down", "ElevenLabs: the answer has no text.");
      return parsed.data.text.trim();
    },
  };
}
