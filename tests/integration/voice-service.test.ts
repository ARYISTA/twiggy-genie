// The ElevenLabs adapter behind the real routes. ElevenLabs itself is a small local server that answers as its
// documentation says, so these tests prove what we send and how we fail, not how well it hears.
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../../apps/server/src/app.ts";
import { MAX_AUDIO_BYTES } from "../../apps/server/src/api/routes/voice.ts";
import { elevenLabs, voiceConfigSchema, voiceFromConfig } from "../../apps/server/src/voice/elevenlabs.ts";
import { createTestCommerce, type TestCommerce } from "../support/commerce.ts";

const KEY = "test-key-that-must-stay-here";
type Seen = { path: string; key: unknown; body: string };
let t: TestCommerce;
let api: string;
let seen: Seen[] = [];
let fail: { status: number; body: string } | null = null;
let closed = 0;
let endless = false;

const read = async (r: IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const part of r) parts.push(part as Buffer);
  return Buffer.concat(parts).toString("latin1");
};
const service = createServer((q, a) => {
  void read(q).then((body) => {
    const path = q.url!;
    seen.push({ path, key: q.headers["xi-api-key"], body });
    if (fail) return a.writeHead(fail.status).end(fail.body);
    if (path.startsWith("/v1/single-use-token/")) return a.end(JSON.stringify({ token: "once-123" }));
    if (path === "/v1/speech-to-text")
      return a.end(JSON.stringify({ text: " मुझे two dosa चाहिए ", language_code: "hin" }));
    a.on("close", () => (closed += a.writableFinished ? 0 : 1));
    a.write(Buffer.alloc(4800, 1));
    if (!endless) a.end(Buffer.alloc(4800, 2));
  });
});
beforeAll(async () => {
  t = await createTestCommerce();
  await new Promise<void>((done) => service.listen(0, "127.0.0.1", done));
  api = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
});
afterAll(async () => {
  service.closeAllConnections();
  service.close();
  await t?.drop();
});
beforeEach(() => {
  seen = [];
  fail = null;
  endless = false;
  closed = 0;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

const settings = {
  apiKey: KEY,
  voiceId: "voice1",
  ttsModel: "eleven_v4",
  liveModel: "scribe_v3_live",
  sttModel: "scribe_v3",
  charactersPerDay: 2000,
  secondsPerDay: 1800,
};
async function open(change: Partial<Parameters<typeof elevenLabs>[0]> | null = {}) {
  const voice = change && elevenLabs({ ...settings, api, ...change });
  const app = createApp(t.ctx, { clientKey: () => Math.random().toString(), allowedHosts: [], voice });
  const token = (
    (await (
      await app.request("/api/eval/token", {
        method: "POST",
        body: JSON.stringify({ diet: "nonveg", allergens: [], city: "Bengaluru" }),
      })
    ).json()) as { token: string }
  ).token;
  return {
    app,
    post: (path: string, body: string | Uint8Array<ArrayBuffer>, as: string | null = token) =>
      app.request(`/api/voice/${path}`, {
        method: "POST",
        body,
        headers: as ? { Authorization: `Bearer ${as}` } : {},
      }),
  };
}
const json = (value: object) => JSON.stringify(value);

it("is off without a key, and says so", async () => {
  expect(voiceFromConfig(voiceConfigSchema.parse({ ELEVENLABS_API_KEY: "" }))).toBeNull();
  const { app, post } = await open(null);
  expect(await (await app.request("/api/options")).json()).toMatchObject({
    voice: { listen: false, speak: false },
  });
  for (const [path, body] of [
    ["listen", json({ tongue: "hindi" })],
    ["speak", json({ text: "hi" })],
    ["transcribe?tongue=hindi", new Uint8Array(6400)],
  ] as const) {
    const response = await post(path, body);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "VOICE_UNAVAILABLE", details: { reason: "setup" } },
    });
  }
  expect((await app.request("/")).headers.get("content-security-policy")).toContain("connect-src 'self';");
});

it("needs a signed-in user", async () => {
  const { post } = await open();
  for (const path of ["listen", "speak", "transcribe?tongue=hindi"])
    expect((await post(path, "{}", null)).status).toBe(401);
  expect(seen).toEqual([]);
});

it("gives the browser a one-time address and never the key", async () => {
  const { app, post } = await open();
  const setups: Record<string, Record<string, string>> = {
    english: { language_code: "en" },
    hinglish: { multilang_mode: "true" },
    hindi: { language_code: "hi", secondary_languages: "en" },
  };
  for (const [tongue, expected] of Object.entries(setups)) {
    const response = await post("listen", json({ tongue }));
    const text = await response.text();
    expect(text).not.toContain(KEY);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const url = new URL((JSON.parse(text) as { url: string }).url);
    expect(url.origin + url.pathname).toBe("wss://api.elevenlabs.io/v1/speech-to-text/realtime");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      model_id: "scribe_v3_live",
      audio_format: "pcm_16000",
      commit_strategy: "vad",
      vad_silence_threshold_secs: "1",
      token: "once-123",
      ...expected,
    });
  }
  expect(seen[0]).toMatchObject({
    key: KEY,
    path: "/v1/single-use-token/realtime_scribe?max_session_duration_seconds=100",
  });
  expect((await app.request("/")).headers.get("content-security-policy")).toContain(
    "connect-src 'self' wss://api.elevenlabs.io;",
  );
  expect(await (await app.request("/api/options")).text()).not.toContain(KEY);
  expect((await post("listen", json({ tongue: "klingon" }))).status).toBe(400);
});

it("transcribes a whole recording", async () => {
  const { post } = await open();
  // 60 seconds: far above the limit for other requests.
  const response = await post("transcribe?tongue=hinglish", new Uint8Array(60 * 32_000));
  expect(await response.json()).toEqual({ text: "मुझे two dosa चाहिए" });
  for (const part of [
    'name="model_id"\r\n\r\nscribe_v3',
    'name="file_format"\r\n\r\npcm_s16le_16',
    'name="language_code"\r\n\r\nhi',
  ])
    expect(seen[0]!.body).toContain(part);
  expect((await post("transcribe?tongue=hinglish", new Uint8Array(100))).status).toBe(400);
  expect((await post("transcribe?tongue=hinglish", new Uint8Array(MAX_AUDIO_BYTES + 2))).status).toBe(400);
  expect((await post("speak", json({ text: "x".repeat(70_000) }))).status).toBe(400);
  expect(seen).toHaveLength(1);
});

it("streams the voice, and stops the work when the user stops listening", async () => {
  const { app, post } = await open();
  const response = await post("speak", json({ text: "Aapka order taiyaar hai." }));
  expect(response.headers.get("content-type")).toBe("audio/pcm");
  expect((await response.arrayBuffer()).byteLength).toBe(9600);
  expect(seen[0]!.path).toBe("/v1/text-to-speech/voice1/stream?output_format=pcm_24000");
  expect(JSON.parse(Buffer.from(seen[0]!.body, "latin1").toString())).toEqual({
    text: "Aapka order taiyaar hai.",
    model_id: "eleven_v4",
  });
  endless = true;
  const reader = (await post("speak", json({ text: "A long story" }))).body!.getReader();
  expect((await reader.read()).done).toBe(false);
  await reader.cancel();
  await vi.waitFor(() => expect(closed).toBe(1));
  expect(await (await app.request("/api/options")).json()).toMatchObject({
    voice: { listen: true, speak: true },
  });
});

it("listens without a voice id, but does not speak", async () => {
  const { app, post } = await open({ voiceId: undefined });
  expect(await (await app.request("/api/options")).json()).toMatchObject({
    voice: { listen: true, speak: false },
  });
  expect((await post("speak", json({ text: "hi" }))).status).toBe(503);
  expect(seen).toEqual([]);
});

it.each([
  [402, json({ detail: { code: "insufficient_credits" } }), "quota"],
  [401, json({ detail: { status: "quota_exceeded" } }), "quota"],
  [401, json({ detail: { code: "invalid_api_key", message: `Bad key ${KEY}` } }), "setup"],
  [403, json({ detail: { code: "subscription_required" } }), "setup"],
  [429, json({ detail: { code: "concurrent_limit_exceeded" } }), "busy"],
  [500, "<html>", "down"],
])("turns HTTP %i into a clear reason, once and without the key", async (status, body, reason) => {
  const { post } = await open();
  fail = { status, body };
  const response = await post("speak", json({ text: "hi" }));
  const text = await response.text();
  expect(response.status).toBe(503);
  expect(JSON.parse(text)).toMatchObject({ error: { code: "VOICE_UNAVAILABLE", details: { reason } } });
  expect(text).not.toContain(KEY);
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(KEY);
  // A second try could be paid for twice.
  expect(seen).toHaveLength(1);
});

it("keeps to its own daily limits", async () => {
  let time = 0;
  const { post } = await open({ charactersPerDay: 10, secondsPerDay: 100, now: () => time });
  expect((await post("speak", json({ text: "12345678" }))).status).toBe(200);
  expect((await post("speak", json({ text: "12345678" }))).status).toBe(503);
  expect((await post("listen", json({ tongue: "english" }))).status).toBe(200);
  expect((await post("listen", json({ tongue: "english" }))).status).toBe(503);
  expect(seen).toHaveLength(2);
  time = 86_400_000;
  expect((await post("speak", json({ text: "12345678" }))).status).toBe(200);
});

it("limits one user's requests in a minute", async () => {
  const { post } = await open();
  const all = [];
  for (let i = 0; i < 13; i++) all.push((await post("speak", json({ text: "hi" }))).status);
  expect(all.slice(0, 12)).toEqual(Array(12).fill(200));
  expect(all[12]).toBe(429);
});

it("says that nothing answered when the service is not reachable", async () => {
  const { post } = await open({ api: "http://127.0.0.1:9" });
  expect(await (await post("listen", json({ tongue: "hindi" }))).json()).toMatchObject({
    error: { details: { reason: "down" } },
  });
});
