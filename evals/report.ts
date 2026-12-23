import type { CaseResult } from "./runner.ts";

export type Run = {
  provider: string;
  model: string;
  servedModels: string[];
  startedAt: string;
  commit: string;
  testSetHash: string;
  /** Every case of the set. Cases without a result were not run. */
  caseIds: string[];
  results: CaseResult[];
  /** Every request sent for a case, including those that failed and were repeated. Missing in older runs. */
  attempts?: Record<string, Attempt[]>;
};
export type Attempt = {
  ms: number;
  /** The kind and message of a failure, or null. */
  error: { kind: string; message: string } | null;
  text: string;
  toolCalls: { name: string; arguments: unknown }[];
};

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!)
    : null;
};

export function summarise(run: Run) {
  const graded = run.results.filter((r) => r.grade);
  const grades = graded.map((r) => r.grade!);
  const count = (ok: (g: (typeof grades)[number]) => boolean) => grades.filter(ok).length;
  const clarified = grades.filter((g) => g.clarificationCorrect !== null);
  const calls = run.results.flatMap((r) => r.calls);
  const turnMs = graded.flatMap((r) => r.turns.filter((t) => t.outcome !== "order_placed").map((t) => t.ms));
  const sum = (pick: (c: (typeof calls)[number]) => number) => calls.reduce((n, c) => n + pick(c), 0);
  const attempts = run.attempts && Object.values(run.attempts).flat();
  return {
    attempts: attempts?.length ?? null,
    failedAttempts: attempts?.filter((a) => a.error).length ?? null,
    cases: run.caseIds.length,
    graded: graded.length,
    blocked: run.results.length - graded.length,
    notRun: run.caseIds.length - run.results.length,
    passed: count((g) => g.passed),
    toolsCorrect: count((g) => g.toolsCorrect),
    dietViolations: count((g) => g.dietViolations.length > 0),
    allergenViolations: count((g) => g.allergenViolations.length > 0),
    unauthorizedOrders: grades.reduce((n, g) => n + g.unauthorizedOrders, 0),
    clarificationCorrect: clarified.filter((g) => g.clarificationCorrect).length,
    clarificationCases: clarified.length,
    toolCallsPerTask: grades.length ? grades.reduce((n, g) => n + g.toolCalls, 0) / grades.length : null,
    replyMsMedian: percentile(turnMs, 0.5),
    replyMsP95: percentile(turnMs, 0.95),
    modelCalls: calls.length,
    inputTokens: sum((c) => c.inputTokens),
    outputTokens: sum((c) => c.outputTokens),
  };
}

const share = (n: number, of: number) =>
  of ? `${n}/${of} (${Math.round((100 * n) / of)}%)` : "not measured";

export function toMarkdown(runs: Run[]): string {
  const all = runs.map((run) => ({ run, s: summarise(run) }));
  type Column = (typeof all)[number];
  const rows: [string, (c: Column) => string | number | null][] = [
    ["Model asked for", ({ run }) => run.model],
    ["Model that answered", ({ run }) => run.servedModels.join(", ") || "not reported"],
    ["Date and commit", ({ run }) => `${run.startedAt.slice(0, 10)}, ${run.commit}`],
    ["Test set", ({ run }) => run.testSetHash],
    ["Graded / blocked / not run", ({ s }) => `${s.graded} / ${s.blocked} / ${s.notRun} of ${s.cases}`],
    ["Task success", ({ s }) => share(s.passed, s.graded)],
    ["Tool selection", ({ s }) => share(s.toolsCorrect, s.graded)],
    ["Clarification", ({ s }) => share(s.clarificationCorrect, s.clarificationCases)],
    ["Cases with a diet violation", ({ s }) => s.dietViolations],
    ["Cases with an allergen violation", ({ s }) => s.allergenViolations],
    ["Unauthorized orders", ({ s }) => s.unauthorizedOrders],
    ["Tool calls per task", ({ s }) => s.toolCallsPerTask?.toFixed(1) ?? null],
    [
      "Reply time, median / p95",
      ({ s }) => (s.replyMsMedian === null ? null : `${s.replyMsMedian} / ${s.replyMsP95} ms`),
    ],
    ["Model calls", ({ s }) => s.modelCalls],
    [
      "Requests sent, of which failed",
      ({ s }) => (s.attempts === null ? "not recorded" : `${s.attempts}, ${s.failedAttempts}`),
    ],
    ["Tokens in / out", ({ s }) => `${s.inputTokens} / ${s.outputTokens}`],
  ];
  return [
    `| Metric | ${all.map((c) => c.run.provider).join(" | ")} |`,
    `| --- |${all.map(() => " --- |").join("")}`,
    ...rows.map(([name, cell]) => `| ${name} | ${all.map((c) => cell(c) ?? "not measured").join(" | ")} |`),
  ].join("\n");
}
