import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";

const ROOT = new URL("../../web/public/", import.meta.url);
/** Every public file is listed here, so no request path ever reaches the file system. */
const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/api.js": ["api.js", "text/javascript; charset=utf-8"],
  "/connect.js": ["connect.js", "text/javascript; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
} as const;

/** The web app. It is a client of `/api` like any other and holds no rules. */
export function webRoutes() {
  const app = new Hono();
  // Only this server's own scripts and data. Text from the model or a menu can never run as code.
  const headers = secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'"],
      connectSrc: ["'self'"],
      formAction: ["'self'"],
      baseUri: ["'none'"],
      frameAncestors: ["'none'"],
    },
    xFrameOptions: "DENY",
  });
  for (const [path, [file, type]] of Object.entries(FILES)) {
    const body = readFileSync(new URL(file, ROOT), "utf8");
    const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;
    app.get(path, headers, (c) => {
      c.header("ETag", etag);
      c.header("Cache-Control", "no-cache");
      if (c.req.header("If-None-Match") === etag) return c.body(null, 304);
      return c.body(body, 200, { "Content-Type": type });
    });
  }
  return app;
}
