import type { Server } from "node:http";

/**
 * Takes no new requests and lets those that have begun finish. After `ms` the rest is cut off, because a client that
 * never sends the end of its request would keep the server open forever. False when something was cut off.
 */
export function closeWithin(server: Server, ms: number): Promise<boolean> {
  return new Promise((done) => {
    let finished = true;
    const timer = setTimeout(() => {
      finished = false;
      server.closeAllConnections();
    }, ms);
    server.close(() => {
      clearTimeout(timer);
      done(finished);
    });
  });
}
