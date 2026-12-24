// Checks the ElevenLabs key and lists the voices it can use. By itself it generates no speech, so it uses no characters.
// `npm run voice:check -- --speak` also asks for one short sentence with the configured voice.
import { z } from "zod";
import { elevenLabs, VoiceError, voiceConfigSchema } from "../apps/server/src/voice/elevenlabs.ts";

const config = voiceConfigSchema.parse(process.env);
const apiKey = config.ELEVENLABS_API_KEY;
if (!apiKey) throw new Error("Set ELEVENLABS_API_KEY in .env first.");
const settings = {
  apiKey,
  voiceId: config.ELEVENLABS_VOICE_ID,
  ttsModel: config.ELEVENLABS_TTS_MODEL,
  liveModel: config.ELEVENLABS_LIVE_MODEL,
  sttModel: config.ELEVENLABS_STT_MODEL,
  charactersPerDay: 200,
  secondsPerDay: 100,
};
const voice = elevenLabs(settings);
const failed = (what: string, error: unknown) => {
  console.error(`${what}: failed. ${error instanceof VoiceError ? error.message : "Unexpected error."}`);
  process.exitCode = 1;
};

const response = await fetch("https://api.elevenlabs.io/v2/voices?page_size=100", {
  headers: { "xi-api-key": apiKey },
});
const listed = z
  .object({
    voices: z.array(z.object({ voice_id: z.string(), name: z.string(), category: z.string().optional() })),
  })
  .safeParse(await response.json().catch(() => null));
if (listed.success) {
  console.log("Voices for ELEVENLABS_VOICE_ID:");
  for (const v of listed.data.voices) console.log(`  ${v.voice_id}  ${v.name} (${v.category ?? "unknown"})`);
} else console.log(`Voices: HTTP ${response.status}. The key may lack the permission to read voices.`);

try {
  await voice.listenLive("hinglish");
  console.log("Live listening: the key can open a session.");
} catch (error) {
  failed("Live listening", error);
}
if (process.argv.includes("--speak")) {
  if (!voice.speak) throw new Error("Set ELEVENLABS_VOICE_ID first.");
  try {
    let bytes = 0;
    const sound = await voice.speak("Namaste! Main Twiggy hoon.", AbortSignal.timeout(30_000));
    for await (const chunk of sound) bytes += chunk.byteLength;
    console.log(`Speech with ${settings.ttsModel}: ${(bytes / 48_000).toFixed(1)} seconds of sound.`);
  } catch (error) {
    failed("Speech", error);
  }
}
