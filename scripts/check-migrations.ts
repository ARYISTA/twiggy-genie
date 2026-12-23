// Fails when schema.ts has changes that no migration contains.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
// Inside the repo because drizzle-kit resolves `out` relative to it.
const temp = mkdtempSync(path.join(root, "node_modules", ".migration-check-"));
try {
  cpSync(path.join(root, "packages/commerce/migrations"), temp, { recursive: true });
  const before = readdirSync(temp).length;
  const out = path.relative(root, temp).replaceAll("\\", "/");
  const run = spawnSync(
    process.execPath,
    [
      "node_modules/drizzle-kit/bin.cjs",
      "generate",
      "--dialect=postgresql",
      "--schema=./packages/commerce/src/db/schema.ts",
      `--out=./${out}`,
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (run.status !== 0) throw new Error(run.stdout + run.stderr);
  if (readdirSync(temp).length !== before) {
    console.error('schema.ts has changes without a migration. Run "npm run db:generate".');
    process.exitCode = 1;
  } else {
    console.log("Migrations match schema.ts.");
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
