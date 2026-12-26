import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import { applications, candidates, db } from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

import { candidateInfo, candidateList, errorBody, fullCandidate } from "./ashby.fixtures";
import * as workable from "./workable.fixtures";

/** Documented provider payloads in, candidates stored in a real Postgres. */
const mocks = vi.hoisted(() => ({ requireJobPermission: vi.fn() }));

vi.mock("@/features/workspaces/permissions-server", () => ({
  requireJobPermission: mocks.requireJobPermission,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);

import {
  importAshbyCandidatesAction,
  importGreenhouseCandidatesAction,
  importJoinCandidatesAction,
  importWorkableCandidatesAction,
} from "./actions";

const KEY = "synthetic_key_0123456789abcdef";

/** Answers the importer's requests in order. */
function provider(...responses: Array<[body: unknown, status?: number]>) {
  const queue = [...responses];
  vi.stubGlobal("fetch", async () => {
    const [body, status = 200] = queue.shift() ?? [{}, 500];
    return new Response(JSON.stringify(body), { status });
  });
}

describe.skipIf(!runPipelineIntegration)("ATS providers (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    mocks.requireJobPermission.mockResolvedValue({
      organization: { id: fx.workspaceId },
      user: { id: fx.userId },
    });
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await fx?.cleanup();
  });

  const stored = async (email: string) =>
    (
      await db
        .select()
        .from(candidates)
        .innerJoin(applications, eq(applications.candidateId, candidates.id))
        .where(and(eq(candidates.workspaceId, fx.workspaceId), eq(candidates.email, email)))
    ).map((row) => row.candidates);
  const total = async () =>
    (await db.select().from(candidates).where(eq(candidates.workspaceId, fx.workspaceId))).length;

  it("stores an Ashby candidate", async () => {
    provider([candidateList([fullCandidate])], [candidateInfo(fullCandidate)]);

    await expect(importAshbyCandidatesAction({ jobId: fx.jobId, apiKey: KEY })).resolves.toMatchObject({
      success: true,
      imported: 1,
      skipped: 0,
      errors: [],
    });
    await expect(stored("adam.hart@example.com")).resolves.toMatchObject([
      {
        firstName: "Adam",
        lastName: "Hart",
        phone: "+1 555 0100",
        location: "Santiago, Chile",
        linkedinUrl: "https://www.linkedin.com/in/adam-hart-example",
        githubUrl: "https://github.com/adam-hart-example",
        websiteUrl: "https://adam.example.com",
        headline: "Engineer at Example Co",
        skills: ["Referral"],
        educationEntries: [{ school: "Example University" }],
        experienceEntries: [{ company: "Example Co", title: "Engineer" }],
      },
    ]);
  });

  it("reports an Ashby error sent with HTTP 200", async () => {
    const before = await total();
    provider([errorBody.responses]);

    await expect(importAshbyCandidatesAction({ jobId: fx.jobId, apiKey: KEY })).resolves.toEqual({
      success: false,
      error: "Ashby rejected the request: application_not_found.",
    });
    expect(await total()).toBe(before);
  });

  it("stores a Workable candidate", async () => {
    provider([workable.list([workable.candidate.id])], [workable.show(workable.candidate)]);

    await expect(
      importWorkableCandidatesAction({ jobId: fx.jobId, subdomain: "demo", apiToken: KEY }),
    ).resolves.toMatchObject({ success: true, imported: 1, skipped: 0, errors: [] });
    await expect(stored("cindy@example.com")).resolves.toMatchObject([
      {
        firstName: "Cindy",
        lastName: "Example",
        phone: "(785)555-0100",
        location: "332 Example Roads, Colorado, USA",
        linkedinUrl: "http://www.linkedin.com/in/cindy_example",
        skills: ["Administration", "Budgeting"],
        educationEntries: [{ school: "Example University" }],
        experienceEntries: [{ company: "Example Co", description: "Managed suppliers.\nKept records." }],
      },
    ]);
  });

  // https://docs.join.com/changelog/v11590-updates
  it("stores a JOIN candidate with professional links", async () => {
    provider([
      [
        {
          id: 1,
          candidate: {
            id: 2,
            firstName: "Grace",
            lastName: "Example",
            email: "grace@example.com",
            professionalLinks: [{ type: "LINKEDIN", url: "https://www.linkedin.com/in/example" }],
          },
        },
      ],
    ]);

    await expect(importJoinCandidatesAction({ jobId: fx.jobId, apiToken: KEY })).resolves.toMatchObject({
      success: true,
      imported: 1,
    });
    await expect(stored("grace@example.com")).resolves.toMatchObject([
      { linkedinUrl: "https://www.linkedin.com/in/example" },
    ]);
  });

  it("explains a refused Greenhouse request and stores nothing", async () => {
    const before = await total();
    provider([{ message: "Resource not found" }, 404]);

    const result = await importGreenhouseCandidatesAction({ jobId: fx.jobId, apiKey: KEY });

    expect(result).toEqual({
      success: false,
      error: expect.stringContaining("Greenhouse removed Harvest v1"),
    });
    expect(await total()).toBe(before);
  });
});
