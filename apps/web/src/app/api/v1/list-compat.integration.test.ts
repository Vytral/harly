import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { generateApiKey } from "@harly/api";
import {
  apiKeys,
  applications,
  candidateFiles,
  candidates,
  db,
  defaultStageRows,
  jobStages,
  jobs,
  member,
  organization,
  user,
} from "@harly/db";

import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

import * as applicationsRoute from "./applications/route";
import * as candidateFilesRoute from "./candidates/[id]/files/route";
import * as candidatesRoute from "./candidates/route";
import * as jobsRoute from "./jobs/route";

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => undefined,
}));

// Exact response bytes of requests that existed in 0.6.4: ordering, cursors and
// fields must not move when filters are added.
const WS = "compat-ws";
const USER = "compat-user";
const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (minute: number) => new Date(Date.UTC(2026, 0, 2, 3, minute, 4, 5));

describe.skipIf(!runPipelineIntegration)("v1 list responses are unchanged", () => {
  let key: string;

  async function cleanup() {
    await db.delete(organization).where(eq(organization.id, WS));
    await db.delete(user).where(eq(user.id, USER));
  }

  beforeAll(async () => {
    await cleanup();
    await db.insert(organization).values({ id: WS, name: "Compat", slug: WS, createdAt: at(0) });
    await db.insert(user).values({
      id: USER,
      name: "Compat Owner",
      email: "compat-owner@example.test",
      createdAt: at(0),
      updatedAt: at(0),
    });
    await db.insert(member).values({
      id: "compat-member",
      organizationId: WS,
      userId: USER,
      role: "owner",
      createdAt: at(0),
    });
    const stamps = (minute: number) => ({ createdAt: at(minute), updatedAt: at(minute) });
    for (const n of [1, 2]) {
      await db.insert(jobs).values({
        id: id(100 + n),
        workspaceId: WS,
        title: `Job ${n}`,
        slug: `job-${n}`,
        employmentType: "full_time",
        workplaceType: "remote",
        description: "Synthetic",
        status: "open",
        publishedAt: at(n),
        createdById: USER,
        ...stamps(n),
      });
      await db.insert(jobStages).values(
        defaultStageRows({ workspaceId: WS, jobId: id(100 + n) }).map((row, index) => ({
          ...row,
          id: id(1000 + n * 100 + index),
        })),
      );
    }
    for (const n of [1, 2, 3]) {
      await db.insert(candidates).values({
        id: id(200 + n),
        workspaceId: WS,
        firstName: "Candidate",
        lastName: String(n),
        email: `compat-${n}@example.test`,
        ...stamps(n),
      });
      await db.insert(applications).values({
        id: id(300 + n),
        workspaceId: WS,
        candidateId: id(200 + n),
        jobId: id(101),
        currentStageId: id(1100),
        appliedAt: at(n),
        ...stamps(n),
      });
    }
    await db.insert(candidateFiles).values({
      id: id(400),
      workspaceId: WS,
      candidateId: id(201),
      fileName: "cv.pdf",
      fileUrl: `/api/storage/file?key=workspaces%2F${WS}%2Fresumes%2Fx%2Fcv.pdf`,
      fileType: "application/pdf",
      fileSize: 10,
      ...stamps(1),
    });
    const generated = generateApiKey({ type: "secret", environment: "test" });
    key = generated.raw;
    await db.insert(apiKeys).values({
      workspaceId: WS,
      name: "compat",
      type: "secret",
      environment: "test",
      prefix: generated.prefix,
      last4: generated.last4,
      hashedKey: generated.hashedKey,
      scopes: ["jobs:read", "candidates:read", "applications:read", "files:read"],
      createdById: USER,
    });
  });

  afterAll(cleanup);

  const request = (path: string) =>
    new Request(`https://example.test${path}`, {
      headers: { authorization: `Bearer ${key}` },
    });

  it("returns the same bytes", async () => {
    const out: Record<string, string> = {};
    const lists = [
      [candidatesRoute, "/api/v1/candidates"],
      [applicationsRoute, "/api/v1/applications"],
      [applicationsRoute, `/api/v1/applications?jobId=${id(101)}&status=active`],
      [jobsRoute, "/api/v1/jobs"],
      [jobsRoute, "/api/v1/jobs?status=open"],
    ] as const;
    for (const [route, path] of lists) {
      const separator = path.includes("?") ? "&" : "?";
      const first = await (await route.GET(request(`${path}${separator}limit=1`))).text();
      out[`${path} page 1`] = first;
      const cursor = JSON.parse(first).meta.pagination.nextCursor as string;
      out[`${path} page 2`] = await (
        await route.GET(request(`${path}${separator}limit=1&cursor=${cursor}`))
      ).text();
      out[path] = await (await route.GET(request(path))).text();
    }
    out.files = await (
      await candidateFilesRoute.GET(request(`/api/v1/candidates/${id(201)}/files`), {
        params: Promise.resolve({ id: id(201) }),
      })
    ).text();
    // The candidate object gained two fields after 0.6.4; everything else is as it was.
    const before = Object.fromEntries(
      Object.entries(out).map(([path, body]) => [
        path,
        JSON.stringify(
          JSON.parse(body, (key, value) => (key === "availability" || key === "talentConsentExpiresAt" ? undefined : value)),
        ),
      ]),
    );
    await expect(`${JSON.stringify(before, null, 2)}\n`).toMatchFileSnapshot(
      "./__snapshots__/list-compat.json",
    );
  });
});
