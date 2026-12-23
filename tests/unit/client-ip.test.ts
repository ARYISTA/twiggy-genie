import { expect, it } from "vitest";
import { clientIp } from "../../apps/server/src/client-ip.ts";
import { readConfig } from "../../apps/server/src/config.ts";

const PROXY = "10.0.0.1";
it.each([
  [undefined, PROXY],
  ["203.0.113.7", "203.0.113.7"],
  ["2001:db8::1", "2001:db8::1"],
  // The visitor sent the first value. The proxy added the last one.
  ["1.1.1.1, 203.0.113.7", "203.0.113.7"],
  ["not an address", PROXY],
  ["", PROXY],
])("reads %j as %s", (header, expected) => expect(clientIp(PROXY, header)).toBe(expected));

const DATABASE_URL = "postgres://x";
it.each([
  [{ DATABASE_URL: "mysql://x" }],
  [{ DATABASE_URL, ALLOWED_HOSTS: "https://example.com" }],
  [{ DATABASE_URL, ALLOWED_HOSTS: "example.com:443" }],
  [{ DATABASE_URL, SERVICE_TIME: "25:00" }],
  [{ DATABASE_URL, CLIENT_IP_HEADER: "x forwarded" }],
  [{ DATABASE_URL, LLM_PROVIDER: "openai" }],
])("refuses to start with %j", (env) => expect(() => readConfig(env)).toThrow("Invalid configuration"));
it("treats an empty setting as not set, and trusts no header by default", () => {
  const config = readConfig({ DATABASE_URL, PORT: "", ALLOWED_HOSTS: " ", CLIENT_IP_HEADER: "" });
  expect(config).toMatchObject({ PORT: 3000, ALLOWED_HOSTS: ["localhost", "127.0.0.1", "[::1]"] });
  expect(config.CLIENT_IP_HEADER).toBeUndefined();
});
