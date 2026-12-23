// Downloads the competition dataset into ./data and checks every file against the committed SHA-256 list.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";
import { assertChecksum, manifest } from "../packages/commerce/src/seed/dataset.ts";

const target = path.resolve(import.meta.dirname, "../data");
const response = await fetch(manifest.url, { signal: AbortSignal.timeout(60_000) });
if (!response.ok) throw new Error(`Dataset download failed: HTTP ${response.status}`);
const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));

// Only expected names are written, so a changed archive cannot place files elsewhere.
const names = Object.keys(manifest.files) as (keyof typeof manifest.files)[];
const files = names.map((name) => {
  const data = archive[`${manifest.folder}/${name}`];
  if (!data) throw new Error(`${name} is missing from the archive.`);
  assertChecksum(name, data);
  return { name, data };
});
await mkdir(target, { recursive: true });
await Promise.all(files.map(({ name, data }) => writeFile(path.join(target, name), data)));
console.log(`Verified ${files.length} files in ${target}`);
