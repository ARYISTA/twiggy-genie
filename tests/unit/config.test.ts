import { expect, it } from "vitest";
import { readConfig } from "../../apps/server/src/config.ts";

const DATABASE_URL = "postgres://x";

it("uses the approved defaults", () => {
  expect(readConfig({ DATABASE_URL })).toMatchObject({
    DELIVERY_SPEED_KMPH: 25,
    SIMULATOR_SPEED: 1,
    QUOTE_TTL_MINUTES: 10,
    SERVICE_TIME: "19:00",
  });
});
it.each([
  [{}],
  [{ DATABASE_URL, DELIVERY_SPEED_KMPH: "0" }],
  [{ DATABASE_URL, SIMULATOR_SPEED: "fast" }],
  [{ DATABASE_URL, PORT: "99999" }],
])("refuses to start with %j", (env) => expect(() => readConfig(env)).toThrow("Invalid configuration"));
