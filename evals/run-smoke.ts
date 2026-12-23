// npm run smoke -- --provider nvidia          shows the plan and sends nothing
// npm run smoke -- --provider nvidia --run    uses a little of the key's quota
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createAdapter, llmConfigSchema, PROVIDERS, type ProviderName } from "@twiggy/genie";
import { runSmoke, STEPS } from "./smoke.ts";

const { values } = parseArgs({ options: { provider: { type: "string" }, run: { type: "boolean" } } });
const name = values.provider as ProviderName;
if (!PROVIDERS.includes(name)) throw new Error(`Use --provider ${PROVIDERS.join(" or ")}.`);
const config = llmConfigSchema.parse(process.env);
// The only provider that this process creates. The fallback setting is ignored, so the other key is never used.
const provider = createAdapter(name, config);
const limits = {
  /** For the whole run, including retries. The run fails instead of going over it. */
  requestsPerDay: 30,
  requestsPerMinute: config.LLM_REQUESTS_PER_MINUTE,
  retries: 1,
  maxWaitMs: 65_000,
};
const secret = (name === "nvidia" ? config.NVIDIA_API_KEY : config.GEMINI_API_KEY)!;

/** Listing models costs no model quota. NVIDIA's list is public, so only the next step proves that the key works. */
async function checkModel(): Promise<string> {
  const [url, headers] =
    name === "nvidia"
      ? ["https://integrate.api.nvidia.com/v1/models", { authorization: `Bearer ${secret}` }]
      : [
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(provider.model)}`,
          { "x-goog-api-key": secret },
        ];
  const response = await fetch(url, {
    headers: headers as Record<string, string>,
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await response.text()).replaceAll(secret, "[key]");
  if (!response.ok) throw new Error(`HTTP ${response.status} ${body.replace(/\s+/g, " ").slice(0, 200)}`);
  if (!body.includes(`"${provider.model}"`) && !body.includes(`"models/${provider.model}"`)) {
    throw new Error(`${provider.model} is not in the provider's list.`);
  }
  return `${provider.model} is available.`;
}

if (!values.run) {
  console.log(`Plan for ${provider.model} at ${name}. Nothing was sent.\n`);
  for (const [step, s] of Object.entries(STEPS)) console.log(`- ${step}: ${s.what} (${s.requests})`);
  console.log(`\nAt most ${limits.requestsPerDay} model requests, ${limits.requestsPerMinute} a minute.`);
  console.log("This script cannot see whether your account is free. Check that first, then add --run.");
} else {
  const startedAt = new Date().toISOString();
  const results = await runSmoke(provider, {
    checkModel,
    secret,
    limits,
    onStep: (r) => console.log(`${r.status.padEnd(7)} ${r.step} (${r.ms} ms): ${r.detail}`),
  });
  const calls = results.flatMap((r) => r.calls);
  const sum = (key: "inputTokens" | "outputTokens") => calls.reduce((n, c) => n + c[key], 0);
  const slowest = Math.round(Math.max(0, ...calls.map((c) => c.latencyMs)));
  const average = calls.length ? Math.round(calls.reduce((n, c) => n + c.latencyMs, 0) / calls.length) : 0;
  const errors = results.flatMap((r) => r.errors);
  const requests = results.reduce((n, r) => n + r.requests, 0);
  console.log(`\nRequests sent: ${requests} of at most ${limits.requestsPerDay}`);
  console.log(`Completed model calls: ${calls.length}, average ${average} ms, slowest ${slowest} ms`);
  console.log(`Tokens: ${sum("inputTokens")} in, ${sum("outputTokens")} out`);
  console.log(`Answered by: ${[...new Set(calls.map((c) => c.servedModel))].join(", ") || "nobody"}`);
  console.log(`Errors: ${errors.length ? errors.map((e) => `${e.kind}: ${e.message}`).join("; ") : "none"}`);

  const file = path.join(
    import.meta.dirname,
    "results",
    `smoke-${name}-${startedAt.replace(/[:.]/g, "-")}.json`,
  );
  mkdirSync(path.dirname(file), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const report = {
    provider: name,
    model: provider.model,
    startedAt,
    commit: git("rev-parse", "HEAD"),
    uncommittedChanges: git("status", "--porcelain") !== "",
    settings: {
      ...limits,
      timeoutSeconds: config.LLM_TIMEOUT_SECONDS,
      ...(name === "nvidia" && { thinking: config.NVIDIA_THINKING }),
    },
    requests,
    cost: "Not reported by the provider. Check the account's dashboard.",
    results,
  };
  writeFileSync(file, `${JSON.stringify(report, null, 2).replaceAll(secret, "[key]")}\n`);
  console.log(`Saved to ${path.relative(process.cwd(), file)}`);
  if (results.some((r) => r.status !== "passed")) process.exitCode = 1;
}
