// Runs Vitest from the canonical path. On Windows, a lowercase drive letter in the terminal's folder
// makes Node load Vitest twice, and every suite then fails with "failed to find the runner".
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";

const root = realpathSync.native(path.resolve(import.meta.dirname, ".."));
const vitest = path.join(root, "node_modules/vitest/vitest.mjs");
const { status } = spawnSync(process.execPath, [vitest, "run", ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
});
process.exitCode = status ?? 1;
