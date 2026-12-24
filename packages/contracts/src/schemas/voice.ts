import { z } from "zod";

/** How the user speaks. It chooses the settings of the speech service and nothing else. */
export const TONGUES = ["english", "hinglish", "hindi"] as const;
export const tongueSchema = z.enum(TONGUES);
export type Tongue = z.infer<typeof tongueSchema>;

/** Longest recording. The limit holds for live speech and for a recording that is sent in one piece. */
export const MAX_SPEECH_SECONDS = 90;
/** What the browser records: 16-bit samples, one channel. */
export const LISTEN_RATE = 16_000;
/** What the server sends to be played: 16-bit samples, one channel. */
export const SPEAK_RATE = 24_000;
export const MAX_SPOKEN_CHARACTERS = 1000;

export const listenInputSchema = z.strictObject({ tongue: tongueSchema });
export const speakInputSchema = z.strictObject({ text: z.string().trim().min(1).max(MAX_SPOKEN_CHARACTERS) });
/** A one-time address at which the browser can stream one recording. */
export const listenTicketSchema = z.object({ url: z.url(), max_seconds: z.number() });
export type ListenTicket = z.infer<typeof listenTicketSchema>;
export const transcriptSchema = z.object({ text: z.string() });
