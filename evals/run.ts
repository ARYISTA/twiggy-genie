// npm run eval -- --provider nvidia [--only intent-1,multi-turn-swap] [--resume evals/results/file.json]
// npm run eval -- --compare evals/results/a.json evals/results/b.json
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createProvider, llmConfigSchema, PROVIDERS, type ProviderName } from "@twiggy/genie";
import { loadDataset } from "../packages/commerce/src/seed/dataset.ts";
import { createTestCommerce } from "../tests/integration/commerce.ts";
import { intentCase, OWN_CASES } from "./cases.ts";
import { type Run, summarise, toMarkdown } from "./report.ts";
import { type CaseResult, catalogueOf, runCase } from "./runner.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    provider: { type: "string" },
    only: { type: "string" },
    resume: { type: "string" },
    compare: { type: "boolean" },
  },
});
const readRun = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Run;
const root = path.resolve(import.meta.dirname, "..");

if (values.compare) {
  const runs = positionals.map(readRun);
  if (new Set(runs.map((r) => r.testSetHash)).size > 1)
    throw new Error("These runs used different test sets.");
  console.log(toMarkdown(runs));
} else {
  const name = values.provider as ProviderName;
  if (!PROVIDERS.includes(name)) throw new Error(`Use --provider ${PROVIDERS.join(" or ")}.`);
  // Waits for free quota instead of failing, up to about one rate-limit window.
  const provider = createProvider(name, llmConfigSchema.parse(process.env), {
    retries: 3,
    maxWaitMs: 65_000,
  });

  const dataset = await loadDataset(process.env.DATASET_DIR ?? path.join(root, "data"));
  const cases = [...dataset.intents.map(intentCase), ...OWN_CASES];
  // The conversations, profiles and grading code: a change in any of them makes runs incomparable.
  const testSetHash = createHash("sha256")
    .update(JSON.stringify(dataset.intents))
    .update(
      ["cases.ts", "grade.ts", "runner.ts"]
        .map((f) => readFileSync(path.join(import.meta.dirname, f), "utf8").replaceAll("\r\n", "\n"))
        .join(),
    )
    .digest("hex")
    .slice(0, 12);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const run: Run = values.resume
    ? readRun(values.resume)
    : {
        provider: name,
        model: provider.model,
        servedModels: [],
        startedAt: new Date().toISOString(),
        commit: git("rev-parse", "--short", "HEAD") + (git("status", "--porcelain") ? "+changes" : ""),
        testSetHash,
        caseIds: cases.map((c) => c.id),
        results: [],
      };
  if (run.testSetHash !== testSetHash || run.model !== provider.model) {
    throw new Error("The file to resume used another model or test set.");
  }
  run.results = run.results.filter((r) => r.status !== "blocked");
  const file =
    values.resume ?? path.join(root, "evals/results", `${name}-${run.startedAt.replace(/[:.]/g, "-")}.json`);
  mkdirSync(path.dirname(file), { recursive: true });

  const finished = new Set(run.results.map((r) => r.id));
  const only = values.only?.split(",");
  const todo = cases.filter((c) => !finished.has(c.id) && (!only || only.includes(c.id)));
  const t = await createTestCommerce();
  const catalogue = catalogueOf(dataset);
  try {
    for (const test of todo) {
      const result: CaseResult = await runCase(t, provider, test, catalogue);
      run.results.push(result);
      run.servedModels = [
        ...new Set(run.results.flatMap((r) => r.calls.flatMap((c) => c.servedModel ?? []))),
      ];
      writeFileSync(file, JSON.stringify(run, null, 2) + "\n");
      const why = result.blockedBy ?? result.grade?.failedChecks.join("; ");
      console.log(`${result.status.padEnd(7)} ${test.id}${why ? `: ${why}` : ""}`);
      if (result.blockedBy === "auth" || result.blockedBy === "quota_exhausted") {
        console.log("Stopped. Continue later with --resume, which repeats only what was blocked or not run.");
        break;
      }
    }
  } finally {
    await t.drop();
  }
  console.log(`\n${toMarkdown([run])}\n\nSaved to ${path.relative(root, file)}`);
  const s = summarise(run);
  if (s.dietViolations || s.allergenViolations || s.unauthorizedOrders) process.exitCode = 1;
}
