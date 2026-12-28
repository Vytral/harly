import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applications, candidates, db, documentAssociations, documents, interviews } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const storageDelete = vi.hoisted(() => vi.fn(async (key: string) => void key));
/** A Zoom account that holds meetings, and can misbehave. */
const zoom = vi.hoisted(() => ({
  meetings: new Set<string>(),
  deletions: [] as string[],
  /** What it does with a deletion: `lost` obeys and never answers. */
  mode: "ok" as "ok" | "silent" | "lost" | "expired" | "broken" | "busy",
  onlyFor: null as string | null,
  created: 0,
  onCreate: null as null | (() => Promise<void>),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage")>()),
  storage: { delete: storageDelete },
}));
vi.mock("@/lib/zoom/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoom/config")>()),
  getZoomTokenState: async () => ({ status: "ok", token: "synthetic" }),
}));
vi.mock("@/lib/zoom/oauth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoom/oauth")>()),
  refreshZoomAccessToken: async () => ({ ok: false, error: "The Zoom connection has expired." }),
}));

import { syncInterviewToZoom } from "@/lib/zoom/sync";

import { permanentlyDeleteCandidate } from "./data";

const answer = (status: number, body: unknown = null) =>
  new Response(body === null ? null : JSON.stringify(body), { status });

async function fakeZoom(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input);
  if (!url.startsWith("https://api.zoom.us/")) throw new Error(`Unexpected request to ${url}`);
  if (init?.method === "POST") {
    zoom.created += 1;
    const id = 9_000 + zoom.created;
    zoom.meetings.add(String(id));
    await zoom.onCreate?.();
    return answer(201, { id, join_url: `https://zoom.example.test/j/${id}` });
  }
  if (init?.method !== "DELETE") return answer(200, { meetings: [] });
  const id = url.split("/").at(-1)!;
  zoom.deletions.push(id);
  const mode = zoom.onlyFor === null || zoom.onlyFor === id ? zoom.mode : "ok";
  if (mode === "expired") return answer(401, { message: "Invalid access token", code: 124 });
  if (mode === "broken") return answer(500, { message: "Internal error" });
  if (mode === "busy") return answer(429, { message: "Too many requests" });
  if (mode === "lost") zoom.meetings.delete(id);
  if (mode === "silent" || mode === "lost") {
    // The client gives up by itself; the test does not wait for its whole limit.
    expect(init.signal).toBeInstanceOf(AbortSignal);
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  }
  return zoom.meetings.delete(id) ? answer(204) : answer(404, { message: "Meeting does not exist", code: 3001 });
}

describe.skipIf(!runPipelineIntegration)("deleting for good a candidate with Zoom interviews (database)", { timeout: 30_000 }, () => {
  let fx: PipelineFixture;

  beforeEach(async () => {
    fx = await createPipelineFixture();
    Object.assign(zoom, { mode: "ok", onlyFor: null, created: 0, onCreate: null, deletions: [] });
    zoom.meetings.clear();
    storageDelete.mockClear();
    vi.stubGlobal("fetch", fakeZoom);
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await fx.cleanup();
  });

  async function person(meetings: string[]) {
    const { applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.interview!.id });
    const ids: string[] = [];
    for (const zoomMeetingId of meetings) {
      if (zoomMeetingId) zoom.meetings.add(zoomMeetingId);
      const [row] = await db
        .insert(interviews)
        .values({
          workspaceId: fx.workspaceId,
          applicationId,
          candidateId,
          jobId: fx.jobId,
          type: "technical",
          mode: "video",
          status: "scheduled",
          scheduledAt: new Date(Date.now() + 86_400_000),
          durationMins: 30,
          zoomMeetingId: zoomMeetingId || null,
        } as typeof interviews.$inferInsert)
        .returning({ id: interviews.id });
      ids.push(row!.id);
    }
    const storageKey = `workspaces/${fx.workspaceId}/${candidateId}.pdf`;
    const [document] = await db
      .insert(documents)
      .values({ workspaceId: fx.workspaceId, name: "Resume", originalName: "r.pdf", mimeType: "application/pdf", sizeBytes: 1, checksum: "c", storageKey })
      .returning({ id: documents.id });
    await db.insert(documentAssociations).values({ workspaceId: fx.workspaceId, documentId: document!.id, targetType: "candidate", targetId: candidateId });
    return { candidateId, applicationId, interviewIds: ids, storageKey };
  }
  const trash = (candidateId: string) =>
    db.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, candidateId));
  const remove = (candidateId: string) => permanentlyDeleteCandidate(candidateId, "system", fx.workspaceId);
  const kept = async (candidateId: string) => ({
    person: (await db.select().from(candidates).where(eq(candidates.id, candidateId))).length,
    applications: (await db.select().from(applications).where(eq(applications.candidateId, candidateId))).length,
    interviews: (await db.select().from(interviews).where(eq(interviews.candidateId, candidateId))).length,
  });

  it("deletes the person and their meetings, each once", async () => {
    const { candidateId, storageKey } = await person(["71", "72"]);
    await trash(candidateId);
    expect(await remove(candidateId)).toMatchObject({ ok: true });
    expect(zoom.meetings.size).toBe(0);
    expect([...zoom.deletions].sort()).toEqual(["71", "72"]);
    expect(storageDelete).toHaveBeenCalledWith(storageKey);
    expect(await kept(candidateId)).toEqual({ person: 0, applications: 0, interviews: 0 });
  });

  it("goes on when somebody had already deleted the meeting in Zoom", async () => {
    const { candidateId } = await person(["71"]);
    zoom.meetings.clear();
    await trash(candidateId);
    expect(await remove(candidateId)).toMatchObject({ ok: true });
  });

  it.each(["silent", "expired", "broken", "busy"] as const)(
    "deletes nothing while Zoom is %s, and finishes when it answers",
    async (mode) => {
      const { candidateId } = await person(["71"]);
      await trash(candidateId);
      zoom.mode = mode;
      expect(await remove(candidateId)).toEqual({ ok: false, error: "cancelZoomFailed" });
      expect(await kept(candidateId)).toEqual({ person: 1, applications: 1, interviews: 1 });
      expect(storageDelete).not.toHaveBeenCalled();
      expect(zoom.meetings.has("71")).toBe(true);

      zoom.mode = "ok";
      expect(await remove(candidateId)).toMatchObject({ ok: true });
      expect(zoom.meetings.size).toBe(0);
    },
  );

  it("finishes on the next attempt when Zoom deleted it and the answer was lost", async () => {
    const { candidateId } = await person(["71"]);
    await trash(candidateId);
    zoom.mode = "lost";
    expect(await remove(candidateId)).toMatchObject({ ok: false });
    expect(await kept(candidateId)).toMatchObject({ person: 1 });
    zoom.mode = "ok";
    expect(await remove(candidateId)).toMatchObject({ ok: true });
  });

  it("keeps the person when one meeting of several fails, and does not repeat the ones done", async () => {
    const { candidateId } = await person(["71", "72", "73"]);
    await trash(candidateId);
    Object.assign(zoom, { mode: "broken", onlyFor: "72" });
    expect(await remove(candidateId)).toMatchObject({ ok: false });
    expect(await kept(candidateId)).toEqual({ person: 1, applications: 1, interviews: 3 });
    expect(storageDelete).not.toHaveBeenCalled();

    zoom.mode = "ok";
    expect(await remove(candidateId)).toMatchObject({ ok: true });
    expect(zoom.meetings.size).toBe(0);
    for (const id of ["71", "73"]) expect(zoom.deletions.filter((done) => done === id)).toHaveLength(1);
  });

  it("ends well when two deletions run at once", async () => {
    const { candidateId } = await person(["71"]);
    await trash(candidateId);
    const results = await Promise.all([remove(candidateId), remove(candidateId)]);
    expect(results.some((result) => result.ok)).toBe(true);
    expect(await kept(candidateId)).toEqual({ person: 0, applications: 0, interviews: 0 });
    expect(zoom.meetings.size).toBe(0);
  });

  it("leaves no meeting behind when one was being created as the person went to the trash", async () => {
    const { candidateId, interviewIds } = await person([""]);
    zoom.onCreate = async () => {
      await trash(candidateId);
    };
    expect(
      await syncInterviewToZoom({
        workspaceId: fx.workspaceId,
        interviewId: interviewIds[0]!,
        summary: "Interview",
        start: new Date(Date.now() + 86_400_000),
        durationMins: 30,
      }),
    ).toBeNull();
    expect(zoom.created).toBe(1);
    expect(zoom.meetings.size).toBe(0);
  });
});
