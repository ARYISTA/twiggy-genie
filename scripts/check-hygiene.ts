// Fails if files that must stay out of this public repository would be committed.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { manifest, sha256 } from "../packages/commerce/src/seed/dataset.ts";

const root = path.resolve(import.meta.dirname, "..");
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean);

const datasetHashes = new Set(Object.values(manifest.files));
const SECRETS =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[A-Za-z0-9_-]{20,}|\bsk_[a-f0-9]{40,}|\bnvapi-[\w-]{20,}|\bAIza[\w-]{35}|\bgsk_[A-Za-z0-9]{20,}|\bgh[pousr]_[A-Za-z0-9]{36}|\bgithub_pat_\w{20,}/;
const RESTRICTED = /mcp\.swiggy\.com|SWIGGY_CLIENT_ID|cs_swiggy_tok/;

const problems: string[] = [];
for (const file of files) {
  if (/(^|\/)\.env(\.|$)/.test(file) && !file.endsWith(".env.example"))
    problems.push(`${file}: environment file`);
  const data = readFileSync(path.join(root, file));
  if (datasetHashes.has(sha256(data))) problems.push(`${file}: competition dataset file`);
  if (file === "scripts/check-hygiene.ts") continue;
  const text = data.toString("utf8");
  if (SECRETS.test(text)) problems.push(`${file}: looks like a secret`);
  if (RESTRICTED.test(text)) problems.push(`${file}: Swiggy-specific integration`);
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Checked ${files.length} files: no secrets, dataset files or restricted material.`);
}
