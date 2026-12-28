import { describe, expect, it } from "vitest";

import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { activeJobs, baseJobs, demoResetJob } from "./jobs";

const names = (demo: boolean) => activeJobs(demo).map((job) => job.name);

describe("activeJobs", () => {
  it("drops the demo-refused jobs and adds demo-reset in demo mode", () => {
    const demo = names(true);
    expect(demo).not.toContain("automations");
    expect(demo).not.toContain("domain-events");
    expect(demo).toContain("demo-reset");
  });

  it("keeps every other job in demo mode", () => {
    const demo = new Set(names(true));
    for (const job of baseJobs) {
      if (job.name === "automations" || job.name === "domain-events" || job.doesNoWorkYet) continue;
      expect(demo.has(job.name)).toBe(true);
    }
  });

  it("schedules automations and domain-events, but not demo-reset, on a normal install", () => {
    const normal = names(false);
    expect(normal).toContain("automations");
    expect(normal).toContain("domain-events");
    expect(normal).not.toContain("demo-reset");
    expect(normal).toEqual(baseJobs.filter((job) => !job.doesNoWorkYet).map((job) => job.name));
  });
});

describe("job list", () => {
  it("has a route in the app for every job path", () => {
    for (const job of activeJobs(true).concat(baseJobs)) {
      const route = fileURLToPath(
        new URL(`../../../apps/web/src/app${job.path}/route.ts`, import.meta.url),
      );
      expect(existsSync(route), job.path).toBe(true);
    }
  });

  it("has a job for every cron route in the app", () => {
    const app = fileURLToPath(new URL("../../../apps/web/src/app", import.meta.url));
    const routes = readdirSync(`${app}/api/cron`, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith("route.ts"))
      .map((file) => `/api/cron/${file.slice(0, -"/route.ts".length)}`);
    const scheduled = [...baseJobs, demoResetJob].map((job) => job.path);

    expect(routes.sort()).toEqual(scheduled.sort());
  });

  // A route that works but is marked idle is never called. Marking one has to be
  // said here as well.
  it("marks no job as doing nothing", () => {
    expect(baseJobs.filter((job) => job.doesNoWorkYet).map((job) => job.name)).toEqual([]);
  });

  it("does not call a job that has no work yet", () => {
    const planned = baseJobs.filter((job) => job.doesNoWorkYet).map((job) => job.name);
    for (const demo of [false, true]) {
      expect(names(demo).filter((name) => planned.includes(name))).toEqual([]);
    }
  });
});
