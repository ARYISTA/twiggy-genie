import { Hono } from "hono";
import { CommerceError } from "@twiggy/commerce";
import { LISTEN_RATE, listenInputSchema, MAX_SPEECH_SECONDS, speakInputSchema } from "@twiggy/contracts";
import { VoiceError, type VoiceService } from "../../voice/elevenlabs.ts";
import { readBody } from "../body.ts";
import type { ApiEnv } from "../middleware/auth.ts";

/** Speech only becomes text for the message box. Nothing here knows about carts, orders or conversations. */
export const MAX_AUDIO_BYTES = (MAX_SPEECH_SECONDS + 5) * LISTEN_RATE * 2;

/** The browser falls back to its own speech for every one of these. `reason` says whether to try again later. */
async function answered<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!(error instanceof VoiceError)) throw error;
    // Without the user's words: the messages hold only the service's own answer.
    console.warn(error.message);
    throw new CommerceError("VOICE_UNAVAILABLE", "The voice service is not available now.", {
      reason: error.problem,
    });
  }
}

export function voiceRoutes(voice: VoiceService | null) {
  const app = new Hono<ApiEnv>();
  const required = () => {
    if (!voice)
      throw new CommerceError("VOICE_UNAVAILABLE", "No voice service is configured on this server.", {
        reason: "setup",
      });
    return voice;
  };
  app.post("/listen", async (c) => {
    const { tongue } = await readBody(c, listenInputSchema);
    c.header("Cache-Control", "no-store");
    return c.json(await answered(required().listenLive(tongue)));
  });
  app.post("/transcribe", async (c) => {
    const { tongue } = listenInputSchema.parse(c.req.query());
    const service = required();
    const audio = new Uint8Array(await c.req.arrayBuffer());
    // A tenth of a second is the least that the service accepts.
    if (audio.byteLength < LISTEN_RATE / 5 || audio.byteLength % 2)
      throw new CommerceError("VALIDATION_FAILED", "The recording is empty or incomplete.");
    return c.json({ text: await answered(service.transcribe(audio, tongue)) });
  });
  app.post("/speak", async (c) => {
    const { text } = await readBody(c, speakInputSchema);
    const { speak } = required();
    if (!speak)
      throw new CommerceError("VOICE_UNAVAILABLE", "No voice is configured on this server.", {
        reason: "setup",
      });
    // When the user stops the voice, the request ends, and so does the work behind it.
    const sound = await answered(speak(text, c.req.raw.signal));
    return c.body(sound, 200, { "Content-Type": "audio/pcm", "Cache-Control": "no-store" });
  });
  return app;
}
