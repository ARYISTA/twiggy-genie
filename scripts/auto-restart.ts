// Restarts the Render service when the site stays down. Run by .github/workflows/auto-restart.yml.
// It has no dependencies, so the workflow needs no `npm ci`.

export interface Options {
  siteUrl: string;
  serviceId: string;
  apiKey: string | undefined;
  /** Also prove that the key works while the site is up. */
  checkKey?: boolean;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
  log?: (message: string) => void;
}

export type Outcome = "healthy" | "recovered" | "restarted" | "redeployed" | "suspended" | "deploying";

interface Deploy {
  status: string;
  createdAt: string;
  commit?: { id: string };
}

const PAUSE_MS = 30_000;
// A free service may need about a minute to wake up, which is not an outage.
const CHECKS_BEFORE_RESTART = 6;
const CHECKS_AFTER_RESTART = 10;
const CHECKS_AFTER_DEPLOY = 20;
// If a deployment did not help, more of them only use up Render's free build minutes.
const REDEPLOY_AFTER_MS = 6 * 60 * 60 * 1000;
const IN_PROGRESS = [
  "created",
  "queued",
  "build_in_progress",
  "pre_deploy_in_progress",
  "update_in_progress",
];

export async function autoRestart(options: Options): Promise<Outcome> {
  const {
    siteUrl,
    serviceId,
    apiKey,
    checkKey = false,
    fetch: request = fetch,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now = Date.now,
    log = console.log,
  } = options;

  const isUp = async () => {
    try {
      // Not /health/ready: that uses the database, which should be able to sleep.
      const response = await request(`${siteUrl}/health/live`, { signal: AbortSignal.timeout(60_000) });
      await response.body?.cancel();
      log(`/health/live: HTTP ${response.status}`);
      return response.status === 200;
    } catch (error) {
      log(`/health/live: ${error instanceof Error ? error.message : "no answer"}`);
      return false;
    }
  };
  const comesUp = async (checks: number) => {
    for (let i = 0; i < checks; i++) {
      await sleep(PAUSE_MS);
      if (await isUp()) return true;
    }
    return false;
  };
  const render = async (method: "GET" | "POST", path: string, body?: object) => {
    if (!apiKey) throw new Error("The repository secret RENDER_API_KEY is missing.");
    const response = await request(`https://api.render.com/v1/services/${serviceId}${path}`, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok)
      throw new Error(`Render answered ${method} ${path || "/"} with HTTP ${response.status}.`);
    return response;
  };

  const up = await isUp();
  if (up) {
    if (checkKey) {
      await render("GET", "");
      log("The Render API key can read the service.");
    }
    return "healthy";
  }
  if (await comesUp(CHECKS_BEFORE_RESTART - 1)) return "recovered";

  const service = (await (await render("GET", "")).json()) as { suspended: string };
  if (service.suspended === "suspended") {
    log("The service is suspended, so it is left alone.");
    return "suspended";
  }
  const listed = (await (await render("GET", "/deploys?limit=20")).json()) as { deploy: Deploy }[];
  const deploys = listed.map((item) => item.deploy);
  if (deploys.some((deploy) => IN_PROGRESS.includes(deploy.status))) {
    log("A deployment is in progress, so the service is left alone.");
    return "deploying";
  }

  log("The site is down. Restarting the service.");
  try {
    await render("POST", "/restart");
    if (await comesUp(CHECKS_AFTER_RESTART)) return "restarted";
  } catch (error) {
    // Render may refuse to restart a service without an instance. A deployment can still help.
    log(error instanceof Error ? error.message : "The restart failed.");
  }

  // The commit that was live, not the newest one: automatic deployment is off on purpose.
  const commitId = deploys.find((deploy) => deploy.status === "live")?.commit?.id;
  if (!commitId) throw new Error("The restart did not help, and there is no live deployment to repeat.");
  if (deploys.some((deploy) => now() - Date.parse(deploy.createdAt) < REDEPLOY_AFTER_MS))
    throw new Error("The restart did not help, and the last deployment is less than 6 hours old.");
  log(`The restart did not help. Deploying ${commitId.slice(0, 7)} again.`);
  await render("POST", "/deploys", { commitId });
  if (await comesUp(CHECKS_AFTER_DEPLOY)) return "redeployed";
  throw new Error("The site is still down after a restart and a deployment.");
}

if (import.meta.main) {
  const { SITE_URL, RENDER_SERVICE_ID, RENDER_API_KEY, CHECK_KEY } = process.env;
  if (!SITE_URL || !RENDER_SERVICE_ID) throw new Error("Set SITE_URL and RENDER_SERVICE_ID.");
  try {
    const outcome = await autoRestart({
      siteUrl: SITE_URL,
      serviceId: RENDER_SERVICE_ID,
      apiKey: RENDER_API_KEY,
      checkKey: CHECK_KEY === "true",
    });
    console.log(`${outcome === "healthy" ? "" : "::warning::"}Result: ${outcome}`);
  } catch (error) {
    console.log(`::error::${error instanceof Error ? error.message : "Unexpected error."}`);
    process.exitCode = 1;
  }
}
