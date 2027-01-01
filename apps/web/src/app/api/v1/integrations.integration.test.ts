import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";

import { generateApiKey } from "@harly/api";
import {
  apiKeys,
  applicationAnswers,
  applicationQuestions,
  applications,
  auditLogs,
  candidateDemographics,
  candidateFiles,
  candidateTags,
  candidates,
  customRoles,
  db,
  jobHiringTeam,
  jobs,
  member,
  user,
} from "@harly/db";

import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";
import { createFileDownloadToken } from "@/server/api/file-download-token";

import * as answersRoute from "./applications/[id]/answers/route";
import * as applicationsRoute from "./applications/route";
import * as fileContentRoute from "./candidates/[id]/files/[fileId]/content/route";
import * as filesRoute from "./candidates/[id]/files/route";
import * as candidatesRoute from "./candidates/route";
import * as downloadRoute from "./file-downloads/route";
import * as teamMemberRoute from "./jobs/[id]/hiring-team/[userId]/route";
import * as teamRoute from "./jobs/[id]/hiring-team/route";
import * as jobsRoute from "./jobs/route";
import * as membersRoute from "./members/route";
import * as reasonsRoute from "./rejection-reasons/route";

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => undefined,
}));
vi.mock("@/server/webhooks/emit", () => ({
  emitWebhookEvent: vi.fn(async () => undefined),
  webhookOptionsAfterPersist: () => ({}),
}));

/** Every scope a key could hold before this release. */
const OLD_SCOPES = [
  "jobs:read", "jobs:write", "candidates:read", "candidates:write",
  "applications:read", "applications:write", "files:read", "tags:read",
  "interviews:write", "webhooks:manage", "api_keys:write",
];
const NEW_SCOPES = ["files:write", "members:read", "hiring_team:read", "hiring_team:write"];
const ALL = [...OLD_SCOPES, ...NEW_SCOPES];
const SCOPED_ROLE = "scoped_recruiter";

type Json = { data: any; meta?: any; error?: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

function request(
  key: string,
  url: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  return new Request(`https://example.test${url}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}
const params = <T extends Record<string, string>>(value: T) => ({
  params: Promise.resolve(value),
});
const json = async (response: Response) => (await response.json()) as Json;

const b64 = (text: string) => Buffer.from(text).toString("base64");

describe.skipIf(!runPipelineIntegration)("REST v1 integration endpoints", () => {
  let fx: PipelineFixture;
  let other: PipelineFixture;
  let uploads: string;
  const tag = randomUUID().slice(0, 8);
  const ownerId = `int-owner-${tag}`;
  const peerId = `int-peer-${tag}`;
  const outsiderId = `int-suspended-${tag}`;
  let ownerKey: string;
  let scopedKey: string;
  let oldKey: string;
  let publishableKey: string;
  let revokedKey: string;
  let foreignKey: string;
  let jobB: string;
  let inScope: { candidateId: string; applicationId: string };
  let outScope: { candidateId: string; applicationId: string };

  async function mintKey(
    workspaceId: string,
    createdById: string,
    scopes: string[],
    type: "secret" | "publishable" = "secret",
  ) {
    const generated = generateApiKey({ type, environment: "test" });
    await db.insert(apiKeys).values({
      workspaceId,
      name: "integration test",
      type,
      environment: "test",
      prefix: generated.prefix,
      last4: generated.last4,
      hashedKey: generated.hashedKey,
      scopes,
      createdById,
    });
    return generated.raw;
  }

  async function addMember(workspaceId: string, userId: string, role: string, status: "active" | "suspended" = "active") {
    await db.insert(member).values({
      id: `m-${randomUUID()}`,
      organizationId: workspaceId,
      userId,
      role,
      status,
      createdAt: new Date(),
    });
  }

  beforeAll(async () => {
    uploads = await mkdtemp(path.join(tmpdir(), "harly-rest-"));
    process.env.UPLOADS_DIR = uploads;
    fx = await createPipelineFixture();
    other = await createPipelineFixture();
    for (const id of [ownerId, peerId, outsiderId]) {
      await db.insert(user).values({
        id,
        name: id,
        email: `${id}@example.test`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
    await addMember(fx.workspaceId, ownerId, "owner");
    await addMember(fx.workspaceId, fx.userId, SCOPED_ROLE);
    await addMember(fx.workspaceId, peerId, "recruiter");
    await addMember(fx.workspaceId, outsiderId, "recruiter", "suspended");
    await addMember(other.workspaceId, other.userId, "owner");
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: SCOPED_ROLE,
      name: "Scoped recruiter",
      permissions: [
        "jobs:view", "jobs:edit", "candidates:view", "candidates:edit",
        "members:read", "hiring_team:manage", "integrations:manage",
      ],
      scope: { jobAccess: "assigned", departments: [], regions: [] },
    });

    const second = await fx.addJob();
    jobB = second.jobId;
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      userId: fx.userId,
      role: "recruiter",
    });
    inScope = await fx.addApplication({ stageId: fx.stages.applied!.id });
    outScope = await fx.addApplication({ stageId: second.stages.screening!.id, jobId: jobB });

    ownerKey = await mintKey(fx.workspaceId, ownerId, ALL);
    scopedKey = await mintKey(fx.workspaceId, fx.userId, ALL);
    oldKey = await mintKey(fx.workspaceId, ownerId, OLD_SCOPES);
    publishableKey = await mintKey(fx.workspaceId, ownerId, ALL, "publishable");
    foreignKey = await mintKey(other.workspaceId, other.userId, ALL);
    revokedKey = await mintKey(fx.workspaceId, ownerId, ALL);
    const [last] = await db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(eq(apiKeys.workspaceId, fx.workspaceId))
      .orderBy(sql`${apiKeys.createdAt} desc`)
      .limit(1);
    await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, last!.id));
  });

  afterAll(async () => {
    await fx?.cleanup();
    await other?.cleanup();
    await db.delete(user).where(inArray(user.id, [ownerId, peerId, outsiderId]));
    await rm(uploads, { recursive: true, force: true });
  });

  /** Each new operation as a call with a given key, against the in-scope records. */
  const operations = () => {
    const job = params({ id: fx.jobId });
    const teamUrl = `/api/v1/jobs/${fx.jobId}/hiring-team`;
    const candidate = params({ id: inScope.candidateId });
    const filesUrl = `/api/v1/candidates/${inScope.candidateId}/files`;
    return {
      members: (key: string) => membersRoute.GET(request(key, "/api/v1/members")),
      team: (key: string) => teamRoute.GET(request(key, teamUrl), job),
      put: (key: string) =>
        teamMemberRoute.PUT(
          request(key, `${teamUrl}/${peerId}`, { method: "PUT", body: { role: "interviewer" } }),
          params({ id: fx.jobId, userId: peerId }),
        ),
      remove: (key: string) =>
        teamMemberRoute.DELETE(
          request(key, `${teamUrl}/${peerId}`, { method: "DELETE" }),
          params({ id: fx.jobId, userId: peerId }),
        ),
      answers: (key: string) =>
        answersRoute.GET(
          request(key, `/api/v1/applications/${inScope.applicationId}/answers`),
          params({ id: inScope.applicationId }),
        ),
      upload: (key: string) =>
        filesRoute.POST(
          request(key, filesUrl, {
            method: "POST",
            body: { fileName: "refused.txt", base64: b64("Synthetic resume") },
          }),
          candidate,
        ),
      download: (key: string) =>
        fileContentRoute.GET(
          request(key, `${filesUrl}/${randomUUID()}/content`),
          params({ id: inScope.candidateId, fileId: randomUUID() }),
        ),
      reasons: (key: string) => reasonsRoute.GET(request(key, "/api/v1/rejection-reasons")),
    };
  };

  it("gives nothing new to a key that holds only older scopes", async () => {
    const ops = operations();
    for (const name of ["members", "team", "put", "remove", "upload"] as const) {
      expect((await ops[name](oldKey)).status, name).toBe(403);
    }
  });

  it("refuses publishable and revoked keys everywhere", async () => {
    for (const [name, run] of Object.entries(operations())) {
      expect([401, 403], name).toContain((await run(publishableKey)).status);
      expect((await run(revokedKey)).status, name).toBe(401);
    }
  });

  it("answers another workspace's key with 404 for records, and only its own lists", async () => {
    const ops = operations();
    for (const name of ["team", "put", "remove", "answers", "upload", "download"] as const) {
      expect((await ops[name](foreignKey)).status, name).toBe(404);
    }
    const members = await json(await ops.members(foreignKey));
    expect(members.data.map((row: { id: string }) => row.id)).toEqual([other.userId]);
    const found = await json(
      await candidatesRoute.GET(
        request(foreignKey, `/api/v1/candidates?updatedSince=2000-01-01T00:00:00Z`),
      ),
    );
    expect(found.data).toEqual([]);
  });

  it("applies the creator's job scope", async () => {
    const jobParams = params({ id: jobB });
    const teamUrl = `/api/v1/jobs/${jobB}/hiring-team`;
    expect((await teamRoute.GET(request(scopedKey, teamUrl), jobParams)).status).toBe(404);
    expect(
      (
        await teamMemberRoute.PUT(
          request(scopedKey, `${teamUrl}/${fx.userId}`, { method: "PUT", body: { role: "recruiter" } }),
          params({ id: jobB, userId: fx.userId }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await answersRoute.GET(
          request(scopedKey, `/api/v1/applications/${outScope.applicationId}/answers`),
          params({ id: outScope.applicationId }),
        )
      ).status,
    ).toBe(404);
  });

  it("filters candidates and applications inside the scope only", async () => {
    await db
      .update(candidates)
      .set({ firstName: "Zed_%", lastName: "Filter", headline: "Synthetic engineer" })
      .where(inArray(candidates.id, [inScope.candidateId, outScope.candidateId]));
    await db.insert(candidateTags).values({
      workspaceId: fx.workspaceId,
      candidateId: inScope.candidateId,
      label: "Priority",
    });
    const [row] = await db.select().from(candidates).where(eq(candidates.id, inScope.candidateId));
    const list = async (key: string, query: string) =>
      (await json(await candidatesRoute.GET(request(key, `/api/v1/candidates?${query}`)))).data.map(
        (item: { id: string }) => item.id,
      );

    expect(await list(ownerKey, `email=${row!.email.toUpperCase()}`)).toEqual([inScope.candidateId]);
    expect(await list(ownerKey, `email=${row!.email.slice(1)}`)).toEqual([]);
    expect((await list(ownerKey, "q=zed_%25+filt")).length).toBe(2);
    // `_` and `%` are text, not wildcards.
    expect(await list(ownerKey, "q=Zed%25%25")).toEqual([]);
    expect(await list(scopedKey, "q=synthetic+ENG")).toEqual([inScope.candidateId]);
    expect(await list(ownerKey, "tag=priority")).toEqual([inScope.candidateId]);
    expect(await list(scopedKey, "updatedSince=2000-01-01T00:00:00Z")).toEqual([inScope.candidateId]);
    expect(await list(ownerKey, "updatedSince=2999-01-01T00:00:00Z")).toEqual([]);

    const noTags = await mintKey(fx.workspaceId, ownerId, ["candidates:read"]);
    expect((await candidatesRoute.GET(request(noTags, "/api/v1/candidates?tag=priority"))).status).toBe(403);
    for (const bad of ["email=", "q=", "updatedSince=yesterday", "tag="]) {
      expect((await candidatesRoute.GET(request(ownerKey, `/api/v1/candidates?${bad}`))).status, bad).toBe(422);
    }

    const apps = async (key: string, query: string) =>
      (await json(await applicationsRoute.GET(request(key, `/api/v1/applications?${query}`)))).data.map(
        (item: { id: string }) => item.id,
      );
    const [{ currentStageId }] = await db
      .select({ currentStageId: applications.currentStageId })
      .from(applications)
      .where(eq(applications.id, outScope.applicationId));
    expect(await apps(ownerKey, `stageId=${currentStageId}`)).toEqual([outScope.applicationId]);
    expect(await apps(scopedKey, `stageId=${currentStageId}`)).toEqual([]);
    expect(await apps(ownerKey, `candidateId=${inScope.candidateId}`)).toEqual([inScope.applicationId]);
    expect(await apps(scopedKey, `candidateId=${outScope.candidateId}`)).toEqual([]);
    expect(await apps(scopedKey, "updatedSince=2000-01-01T00:00:00Z")).toEqual([inScope.applicationId]);

    const jobIds = (
      await json(await jobsRoute.GET(request(scopedKey, "/api/v1/jobs?updatedSince=2000-01-01T00:00:00Z")))
    ).data.map((item: { id: string }) => item.id);
    expect(jobIds).toEqual([fx.jobId]);
  });

  it("walks updatedSince without skipping or repeating equal and sub-millisecond timestamps", async () => {
    const ids: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      const [created] = await db
        .insert(candidates)
        .values({
          workspaceId: fx.workspaceId,
          firstName: "Walk",
          lastName: String(index),
          email: `walk-${index}-${tag}@example.test`,
        })
        .returning({ id: candidates.id });
      ids.push(created!.id);
    }
    // Four rows share one instant; the rest differ only by microseconds.
    for (const [index, id] of ids.entries()) {
      const micros = index < 4 ? 500 : 500 + index;
      await db.execute(
        sql`update candidates set updated_at = ${`2030-01-01T00:00:00.000${micros}Z`}::timestamptz where id = ${id}::uuid`,
      );
    }
    const walk = async (limit: number, during?: (page: number) => Promise<void>) => {
      const seen: string[] = [];
      let cursor = "";
      for (let page = 0; ; page += 1) {
        const body = await json(
          await candidatesRoute.GET(
            request(ownerKey, `/api/v1/candidates?updatedSince=2030-01-01T00:00:00Z&limit=${limit}${cursor}`),
          ),
        );
        seen.push(...body.data.map((item: { id: string }) => item.id));
        if (!body.meta.pagination.hasMore) return seen;
        cursor = `&cursor=${body.meta.pagination.nextCursor}`;
        await during?.(page);
      }
    };
    for (const limit of [1, 2, 3]) {
      const seen = await walk(limit);
      expect(seen).toHaveLength(ids.length);
      expect(new Set(seen)).toEqual(new Set(ids));
    }

    // A row changed before the walk reaches it moves ahead and is returned once,
    // and nothing else moves. One changed after it was returned comes back.
    const order = await walk(100);
    const unseen = order[6]!;
    const returned = order[0]!;
    const touched = await walk(2, async (page) => {
      if (page !== 0) return;
      for (const id of [unseen, returned]) {
        await db.update(candidates).set({ updatedAt: new Date("2031-01-01T00:00:00Z") }).where(eq(candidates.id, id));
      }
    });
    expect(touched.filter((id) => id === unseen)).toHaveLength(1);
    expect(touched.filter((id) => id === returned)).toHaveLength(2);
    expect(touched).toHaveLength(ids.length + 1);
    expect(new Set(touched)).toEqual(new Set(ids));

    const newest = await json(await candidatesRoute.GET(request(ownerKey, "/api/v1/candidates?limit=1")));
    const wrong = await candidatesRoute.GET(
      request(ownerKey, `/api/v1/candidates?updatedSince=2030-01-01T00:00:00Z&cursor=${newest.meta.pagination.nextCursor}`),
    );
    expect(wrong.status).toBe(400);
  });

  it("lists active members with id, name, email and role only", async () => {
    const seen: Array<Record<string, string>> = [];
    let cursor = "";
    for (;;) {
      const body = await json(await membersRoute.GET(request(ownerKey, `/api/v1/members?limit=1${cursor}`)));
      seen.push(...body.data);
      if (!body.meta.pagination.hasMore) break;
      cursor = `&cursor=${body.meta.pagination.nextCursor}`;
    }
    expect(seen.map((row) => row.id).sort()).toEqual([ownerId, fx.userId, peerId].sort());
    expect(Object.keys(seen[0]!).sort()).toEqual(["email", "id", "name", "role"]);
  });

  it("adds, changes and removes hiring team members, keeping a recruiter", async () => {
    const url = (userId: string) => `/api/v1/jobs/${fx.jobId}/hiring-team/${userId}`;
    const put = (userId: string, role: string, headers?: Record<string, string>) =>
      teamMemberRoute.PUT(
        request(ownerKey, url(userId), { method: "PUT", body: { role }, headers }),
        params({ id: fx.jobId, userId }),
      );
    const remove = (userId: string) =>
      teamMemberRoute.DELETE(request(ownerKey, url(userId), { method: "DELETE" }), params({ id: fx.jobId, userId }));

    expect((await put(outsiderId, "interviewer")).status).toBe(422);
    expect((await put(other.userId, "interviewer")).status).toBe(422);
    expect((await put(fx.userId, "interviewer")).status).toBe(409);
    expect((await remove(fx.userId)).status).toBe(409);

    const headers = { "idempotency-key": `team-${tag}` };
    const added = await put(peerId, "interviewer", headers);
    expect(added.status).toBe(200);
    expect((await json(added)).data).toMatchObject({ userId: peerId, role: "interviewer" });
    const replay = await put(peerId, "interviewer", headers);
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect((await put(peerId, "recruiter", headers)).status).toBe(409);
    const audits = await db
      .select({ actorId: auditLogs.actorId })
      .from(auditLogs)
      .where(and(eq(auditLogs.workspaceId, fx.workspaceId), eq(auditLogs.action, "hiring_team.member_added")));
    expect(audits).toEqual([{ actorId: ownerId }]);

    // Two callers removing the two last recruiters: one must be refused.
    expect((await put(peerId, "recruiter")).status).toBe(200);
    const [first, second] = await Promise.all([remove(peerId), remove(fx.userId)]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const team = await db.select().from(jobHiringTeam).where(eq(jobHiringTeam.jobId, fx.jobId));
    expect(team.filter((row) => row.role === "recruiter")).toHaveLength(1);
    // Repeating a removal is harmless.
    const gone = first.status === 200 ? peerId : fx.userId;
    expect((await json(await remove(gone))).data).toEqual({ removed: false });

    await db.delete(jobHiringTeam).where(eq(jobHiringTeam.jobId, fx.jobId));
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId,
      jobId: fx.jobId,
      userId: fx.userId,
      role: "recruiter",
    });
  });

  it("returns cover letter and answers without consent or self-identification", async () => {
    const question = async (key: string, type: string, order: number) => {
      const [row] = await db
        .insert(applicationQuestions)
        .values({ workspaceId: fx.workspaceId, jobId: fx.jobId, key, label: `Current ${key}`, type, order })
        .returning({ id: applicationQuestions.id });
      return row!.id;
    };
    const why = await question("why", "long_text", 1);
    const legacy = await question("legacy", "short_text", 2);
    const consent = await question("consent", "consent", 3);
    const legacyConsent = await question("oldconsent", "consent", 4);
    const base = { workspaceId: fx.workspaceId, applicationId: inScope.applicationId };
    await db.insert(applicationAnswers).values([
      { ...base, questionId: why, answer: "Because", questionLabel: "Why us?", questionType: "long_text" },
      { ...base, questionId: legacy, answer: "Old answer" },
      { ...base, questionId: consent, answer: "agree", questionLabel: "Agree?", questionType: "consent" },
      { ...base, questionId: legacyConsent, answer: "agree" },
    ]);
    await db.insert(candidateDemographics).values({
      workspaceId: fx.workspaceId,
      candidateId: inScope.candidateId,
      gender: "self-identified-value",
      consentAt: new Date(),
    });
    await db.update(applications).set({ coverLetter: "Dear team" }).where(eq(applications.id, inScope.applicationId));

    const response = await operations().answers(ownerKey);
    const text = await response.text();
    expect(text).not.toContain("self-identified-value");
    expect(text).not.toContain("agree");
    expect(JSON.parse(text).data).toEqual({
      applicationId: inScope.applicationId,
      coverLetter: "Dear team",
      answers: [
        { questionId: why, label: "Why us?", type: "long_text", answer: "Because" },
        { questionId: legacy, label: "Current legacy", type: "short_text", answer: "Old answer" },
      ],
    });
  });

  it("lists rejection reasons", async () => {
    const body = await json(await operations().reasons(ownerKey));
    expect(body.data.map((row: { code: string }) => row.code)).toContain("other");
  });

  const upload = (key: string, candidateId: string, body: unknown, headers?: Record<string, string>) =>
    filesRoute.POST(
      request(key, `/api/v1/candidates/${candidateId}/files`, { method: "POST", body, headers }),
      params({ id: candidateId }),
    );
  const storedObjects = async () =>
    (await readdir(uploads, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).length;

  it("uploads with content checks, once per content, inside the scope", async () => {
    const resume = { fileName: "cv.txt", base64: b64("Synthetic resume text") };
    expect((await upload(scopedKey, outScope.candidateId, resume)).status).toBe(404);
    expect((await upload(ownerKey, inScope.candidateId, { fileName: "cv.pdf", base64: b64("not a pdf") })).status).toBe(422);
    expect((await upload(ownerKey, inScope.candidateId, { fileName: "cv.exe", base64: b64("MZ") })).status).toBe(422);
    expect((await upload(ownerKey, inScope.candidateId, { fileName: "cv.txt" })).status).toBe(422);
    for (const url of ["http://example.com/cv.txt", "https://127.0.0.1/cv.txt", "https://169.254.169.254/cv.txt"]) {
      expect((await upload(ownerKey, inScope.candidateId, { fileName: "cv.txt", url })).status, url).toBe(422);
    }
    const oversized = await upload(ownerKey, inScope.candidateId, {
      fileName: "cv.txt",
      base64: "A".repeat(14 * 1024 * 1024),
    });
    expect(oversized.status).toBe(400);
    expect(await storedObjects()).toBe(0);

    const headers = { "idempotency-key": `upload-${tag}` };
    const created = await upload(ownerKey, inScope.candidateId, resume, headers);
    expect(created.status).toBe(201);
    const file = (await json(created)).data;
    expect(Object.keys(file).sort()).toEqual(["createdAt", "fileName", "fileSize", "fileType", "id"]);
    expect((await upload(ownerKey, inScope.candidateId, resume, headers)).headers.get("Idempotent-Replayed")).toBe("true");
    const again = await upload(ownerKey, inScope.candidateId, resume);
    expect(again.status).toBe(200);
    expect((await json(again)).data.id).toBe(file.id);

    const racing = { fileName: "race.txt", base64: b64("Another synthetic resume") };
    const results = await Promise.all([1, 2, 3].map(() => upload(ownerKey, inScope.candidateId, racing)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    const rows = await db.select().from(candidateFiles).where(eq(candidateFiles.candidateId, inScope.candidateId));
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.uploadedById === ownerId)).toBe(true);
    expect(await storedObjects()).toBe(2);
  });

  it("downloads through a short link that dies with the key", async () => {
    const [row] = await db
      .select()
      .from(candidateFiles)
      .where(and(eq(candidateFiles.candidateId, inScope.candidateId), eq(candidateFiles.fileName, "cv.txt")));
    const redirect = (key: string, candidateId: string, fileId: string) =>
      fileContentRoute.GET(
        request(key, `/api/v1/candidates/${candidateId}/files/${fileId}/content`),
        params({ id: candidateId, fileId }),
      );
    const follow = (location: string) => downloadRoute.GET(new Request(location));

    // A file id under another candidate is not found.
    expect((await redirect(ownerKey, outScope.candidateId, row!.id)).status).toBe(404);
    expect((await redirect(scopedKey, outScope.candidateId, row!.id)).status).toBe(404);

    const fresh = await mintKey(fx.workspaceId, fx.userId, ["files:read"]);
    const response = await redirect(fresh, inScope.candidateId, row!.id);
    expect(response.status).toBe(302);
    const location = response.headers.get("location")!;
    expect(location).not.toContain("resumes");
    const downloaded = await follow(location);
    expect(downloaded.status).toBe(200);
    expect(await downloaded.text()).toBe("Synthetic resume text");
    expect(downloaded.headers.get("content-disposition")).toContain('filename="cv.txt"');
    expect(downloaded.headers.get("cache-control")).toBe("private, no-store");

    expect((await follow(`${location}x`)).status).toBe(404);
    const [keyRow] = await db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(and(eq(apiKeys.workspaceId, fx.workspaceId), eq(apiKeys.createdById, fx.userId)))
      .orderBy(sql`${apiKeys.createdAt} desc`)
      .limit(1);
    const grant = {
      keyId: keyRow!.id,
      workspaceId: fx.workspaceId,
      candidateId: inScope.candidateId,
      fileId: row!.id,
    };
    const expired = createFileDownloadToken(grant, Date.now() - 61_000);
    expect((await follow(`https://example.test/api/v1/file-downloads?token=${expired}`)).status).toBe(404);

    await db.delete(jobHiringTeam).where(eq(jobHiringTeam.userId, fx.userId));
    expect((await follow(location)).status).toBe(404);
    await db.insert(jobHiringTeam).values({
      workspaceId: fx.workspaceId, jobId: fx.jobId, userId: fx.userId, role: "recruiter",
    });
    await db.update(member).set({ status: "suspended" }).where(eq(member.userId, fx.userId));
    expect((await follow(location)).status).toBe(401);
    await db.update(member).set({ status: "active" }).where(eq(member.userId, fx.userId));
    await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, keyRow!.id));
    expect((await follow(location)).status).toBe(401);
  });

  it("stops a key on every new endpoint when its creator is suspended", async () => {
    await db.update(member).set({ status: "suspended" }).where(eq(member.userId, fx.userId));
    for (const [name, run] of Object.entries(operations())) {
      expect((await run(scopedKey)).status, name).toBe(401);
    }
    await db.update(member).set({ status: "active" }).where(eq(member.userId, fx.userId));
  });

  it("hides a trashed job and never changes anything through another job's link", async () => {
    await db.update(jobs).set({ deletedAt: new Date() }).where(eq(jobs.id, jobB));
    expect(
      (await teamRoute.GET(request(ownerKey, `/api/v1/jobs/${jobB}/hiring-team`), params({ id: jobB }))).status,
    ).toBe(404);
  });
});
