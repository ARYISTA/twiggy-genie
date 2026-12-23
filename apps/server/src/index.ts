import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { connect, serviceClockFrom } from "@twiggy/commerce";
import { providerFromConfig } from "@twiggy/genie";
import { createApp } from "./app.ts";
import { readConfig } from "./config.ts";

const config = readConfig(process.env);
const llm = providerFromConfig(config);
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
    clientKey: (c) => getConnInfo(c).remote.address ?? "unknown",
    allowedHosts: config.ALLOWED_HOSTS,
    llm,
  },
);

const server = serve({ fetch: app.fetch, hostname: config.HOST, port: config.PORT }, ({ port }) => {
  console.log(`Twiggy is running on http://${config.HOST}:${port}`);
  console.log(
    llm ? `Genie uses ${llm.model} at ${llm.name}.` : "Genie is off: set LLM_PROVIDER to turn it on.",
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => server.close(() => void pool.end()));
}
