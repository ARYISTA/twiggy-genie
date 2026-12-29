import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";

const ROOT = new URL("../../web/public/", import.meta.url);
/** Every public file is listed here, so no request path ever reaches the file system. */
const PAGES = { "/": "index.html", "/style.css": "style.css", "/icon.svg": "icon.svg" };
const SCRIPTS = [
  "api",
  "app",
  "art",
  "cart",
  "chat",
  "connect",
  "ears",
  "face",
  "header",
  "mascot",
  "nav",
  "orders",
  "player",
  "profile",
  "shops",
  "sound",
  "speech",
  "stage",
  "state",
  "ui",
  "voice",
  "welcome",
  "worklet",
];
const FONTS = [
  "anek-latin-latin-wght-normal",
  "onest-latin-wght-normal",
  "onest-latin-ext-wght-normal",
  "pixelify-sans-latin-wght-normal",
];
const FILES: Record<string, URL> = {
  ...Object.fromEntries(Object.entries(PAGES).map(([path, file]) => [path, new URL(file, ROOT)])),
  ...Object.fromEntries(SCRIPTS.map((name) => [`/${name}.js`, new URL(`${name}.js`, ROOT)])),
  ...Object.fromEntries(FONTS.map((name) => [`/fonts/${name}.woff2`, new URL(`fonts/${name}.woff2`, ROOT)])),
  // Genie's checks read messages with this file, and the page shows the user the same reading.
  "/roman.js": new URL("../../../packages/genie/src/roman.js", import.meta.url),
  // Motion's 5 kB build for browsers. It belongs to a package that Motion depends on, so it is found from there.
  "/motion.js": pathToFileURL(
    path.join(
      path.dirname(createRequire(import.meta.resolve("motion")).resolve("framer-motion/dom/mini")),
      "../dom-mini.js",
    ),
  ),
};
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  svg: "image/svg+xml",
  woff2: "font/woff2",
};

/** Best first. Every file is compressed once, at the start. */
const ENCODINGS = [
  ["br", (body: Buffer) => brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } })],
  ["gzip", (body: Buffer) => gzipSync(body, { level: 9 })],
] as const;
/** Whether the browser reads this encoding: it is named, and not with a weight of zero. */
const accepts = (header: string, encoding: string) =>
  header.split(",").some((part) => {
    const [name, ...rest] = part.split(";").map((s) => s.trim().toLowerCase());
    return name === encoding && !rest.some((r) => /^q=0(\.0*)?$/.test(r));
  });

/**
 * The web app. It is a client of `/api` like any other and holds no rules. `liveSpeech` is the one outside address that
 * the page may connect to, for speech that the user is speaking.
 */
export function webRoutes(liveSpeech?: string) {
  const app = new Hono();
  // Only this server's own scripts and data. Text from the model or a menu can never run as code.
  const headers = secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'"],
      fontSrc: ["'self'"],
      connectSrc: ["'self'", ...(liveSpeech ? [liveSpeech] : [])],
      formAction: ["'self'"],
      baseUri: ["'none'"],
      frameAncestors: ["'none'"],
    },
    xFrameOptions: "DENY",
  });
  for (const [path, file] of Object.entries(FILES)) {
    const body = readFileSync(file);
    const type = TYPES[file.pathname.split(".").at(-1) ?? ""] ?? "application/octet-stream";
    // Weak, because the compressed forms share it.
    const etag = `W/"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;
    // Fonts are compressed already.
    const small = type === TYPES.woff2 ? [] : ENCODINGS.map(([name, press]) => [name, press(body)] as const);
    app.get(path, headers, (c) => {
      c.header("ETag", etag);
      if (small.length) c.header("Vary", "Accept-Encoding");
      c.header("Cache-Control", "no-cache");
      if (c.req.header("If-None-Match") === etag) return c.body(null, 304);
      const best = small.find(([name]) => accepts(c.req.header("Accept-Encoding") ?? "", name));
      if (best) c.header("Content-Encoding", best[0]);
      return c.body(best?.[1] ?? body, 200, { "Content-Type": type });
    });
  }
  return app;
}
