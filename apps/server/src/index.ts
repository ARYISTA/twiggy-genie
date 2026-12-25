import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { connect, serviceClockFrom } from "@twiggy/commerce";
import { DEFAULT_LIMITS, providerFromConfig } from "@twiggy/genie";
import { createApp } from "./app.ts";
import { clientIp } from "./client-ip.ts";
import { readConfig } from "./config.ts";
import { voiceFromConfig } from "./voice/elevenlabs.ts";

const config = readConfig(process.env);
// One line of JSON for every model call. It holds no text, user or key.
const llm = providerFromConfig(config, {
  record: (call) => (call.permanent ? console.error : console.log)(JSON.stringify(call)),
});
const voice = voiceFromConfig(config);
const { db, pool } = connect(config.DATABASE_URL);
const app = createApp(
  {
    db,
    now: () => new Date(),
    serviceClock: serviceClockFrom(config.SERVICE_TIME),
    deliverySpeedKmph: config.DELIVERY_SPEED_KMPH,
    simulatorSpeed: config.SIMULATOR_SPEED,
    quoteTtlMinutes: config.QUOTE_TTL_MINUTES,
  },
  {
    clientKey: (c) =>
      clientIp(
        getConnInfo(c).remote.address,
        config.CLIENT_IP_HEADER && c.req.header(config.CLIENT_IP_HEADER),
      ),
    allowedHosts: config.ALLOWED_HOSTS,
    llm,
    genieLimits: { ...DEFAULT_LIMITS, maxInputTokens: config.LLM_INPUT_TOKEN_BUDGET },
    voice,
  },
);

const server = serve({ fetch: app.fetch, hostname: config.HOST, port: config.PORT }, ({ port }) => {
  console.log(`Twiggy is running on http://${config.HOST}:${port}`);
  console.log(
    llm
      ? `Genie uses ${llm
          .health()
          .map((p) => `${p.model} at ${p.provider}`)
          .join(", then ")}.`
      : "Genie is off: set LLM_PROVIDER to turn it on.",
  );
  console.log(
    !voice
      ? "Voice uses the browser only: set ELEVENLABS_API_KEY for ElevenLabs."
      : `Voice uses ElevenLabs${voice.speak ? "" : " for listening. Set ELEVENLABS_VOICE_ID for Twiggy's voice"}.`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  // Answers that have started are finished, so an order that is being placed is not cut off.
  process.once(signal, () => server.close(() => void pool.end()));
}
