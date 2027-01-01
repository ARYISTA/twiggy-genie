import { describe, expect, it } from "vitest";
import { autoRestart, type Options } from "../../scripts/auto-restart.ts";

const NOW = Date.parse("2027-01-01T12:00:00Z");
const OLD = "2026-12-29T19:02:58Z";
const live = { status: "live", createdAt: OLD, commit: { id: "abc1234def" } };

interface World {
  /** Whether the site answers, given the changes made so far and the number of checks. */
  up: (posts: string[], checks: number) => boolean;
  deploys?: object[];
  suspended?: string;
  restartStatus?: number;
}

function setUp(world: World, extra: Partial<Options> = {}) {
  const posts: string[] = [];
  const bodies: unknown[] = [];
  let checks = 0;
  let apiCalls = 0;
  const fake = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === "https://site.test/health/live")
      return Promise.resolve(new Response("", { status: world.up(posts, ++checks) ? 200 : 502 }));
    apiCalls++;
    const path = url.replace("https://api.render.com/v1/services/srv-1", "");
    if (init?.method === "POST") {
      posts.push(path);
      bodies.push(typeof init.body === "string" ? JSON.parse(init.body) : undefined);
      return Promise.resolve(
        new Response("", { status: path === "/restart" ? (world.restartStatus ?? 200) : 201 }),
      );
    }
    if (path === "") return Promise.resolve(Response.json({ suspended: world.suspended ?? "not_suspended" }));
    return Promise.resolve(Response.json((world.deploys ?? [live]).map((deploy) => ({ deploy }))));
  };
  const run = autoRestart({
    siteUrl: "https://site.test",
    serviceId: "srv-1",
    apiKey: "key",
    fetch: fake,
    sleep: () => Promise.resolve(),
    now: () => NOW,
    log: () => undefined,
    ...extra,
  });
  return { run, posts, bodies, apiCalls: () => apiCalls };
}

describe("autoRestart", () => {
  it("does not call Render while the site is up, even without a key", async () => {
    const t = setUp({ up: () => true }, { apiKey: undefined });
    expect(await t.run).toBe("healthy");
    expect(t.apiCalls()).toBe(0);
  });
  it("reports a missing key when asked to check it", async () => {
    await expect(setUp({ up: () => true }, { apiKey: "", checkKey: true }).run).rejects.toThrow(
      "RENDER_API_KEY",
    );
  });
  it("gives a sleeping service time to wake up", async () => {
    const t = setUp({ up: (_, checks) => checks >= 4 });
    expect(await t.run).toBe("recovered");
    expect(t.posts).toEqual([]);
  });
  it("restarts a service that stays down", async () => {
    const t = setUp({ up: (posts) => posts.includes("/restart") });
    expect(await t.run).toBe("restarted");
    expect(t.posts).toEqual(["/restart"]);
  });
  it.each([200, 400])(
    "deploys the live commit again if the restart (HTTP %i) does not help",
    async (status) => {
      const newer = { status: "build_failed", createdAt: OLD, commit: { id: "fff9999" } };
      const t = setUp({
        up: (posts) => posts.includes("/deploys"),
        deploys: [newer, live],
        restartStatus: status,
      });
      expect(await t.run).toBe("redeployed");
      expect(t.posts).toEqual(["/restart", "/deploys"]);
      expect(t.bodies[1]).toEqual({ commitId: "abc1234def" });
    },
  );
  it("does not deploy again and again", async () => {
    const t = setUp({ up: () => false, deploys: [{ ...live, createdAt: "2027-01-01T08:00:00Z" }] });
    await expect(t.run).rejects.toThrow("less than 6 hours old");
    expect(t.posts).toEqual(["/restart"]);
  });
  it("leaves a suspended service alone", async () => {
    const t = setUp({ up: () => false, suspended: "suspended" });
    expect(await t.run).toBe("suspended");
    expect(t.posts).toEqual([]);
  });
  it("leaves a running deployment alone", async () => {
    const t = setUp({ up: () => false, deploys: [{ status: "build_in_progress", createdAt: OLD }, live] });
    expect(await t.run).toBe("deploying");
    expect(t.posts).toEqual([]);
  });
  it("fails if nothing helps", async () => {
    await expect(setUp({ up: () => false }).run).rejects.toThrow("still down");
  });
});
