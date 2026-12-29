import { createServer, type RequestListener } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { expect, it } from "vitest";
import { closeWithin } from "../../apps/server/src/shutdown.ts";

const listen = async (handler: RequestListener) => {
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { server, port: (server.address() as AddressInfo).port };
};

it("ends although a client holds a half-sent request", async () => {
  const { server, port } = await listen((req, res) => {
    // Like the real routes, which read the whole body first.
    req.resume().on("end", () => res.end("ok"));
  });
  const client = connect(port, "127.0.0.1");
  const cut = new Promise<void>((done) => client.on("close", () => done()).on("error", () => {}));
  const arrived = new Promise((done) => server.once("connection", done));
  client.write("POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nhalf");
  await arrived;
  expect(await closeWithin(server, 300)).toBe(false);
  await cut;
});

it("lets an answer finish that has begun, and does not wait longer than that", async () => {
  let begun = () => {};
  const started = new Promise<void>((done) => (begun = done));
  const { server, port } = await listen((_, res) => {
    begun();
    setTimeout(() => res.end("complete"), 200);
  });
  const answer = fetch(`http://127.0.0.1:${port}`).then((r) => r.text());
  await started;
  const from = performance.now();
  expect(await closeWithin(server, 20_000)).toBe(true);
  expect(performance.now() - from).toBeLessThan(5000);
  expect(await answer).toBe("complete");
});
