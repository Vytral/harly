import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

import { candidateNotes, customRoles, db } from "@harly/db";

import {
  createAuthorizationFixture,
  type AuthorizationFixture,
} from "@/test-support/authorization-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const ctx = vi.hoisted(() => ({ workspaceId: "", userId: "", roleKey: "owner" }));
const audit = vi.hoisted(() => vi.fn<(event: { action: string; resourceId?: string }) => Promise<boolean>>(async () => true));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit-log", () => ({ logAuditEvent: audit }));
vi.mock("@/lib/mail/feature-flag", () => ({ isMailUnificationEnabled: vi.fn(async () => true) }));
vi.mock("@/lib/mail/send-canonical-email", () => ({ sendCanonicalEmail: vi.fn() }));
vi.mock("@/lib/mail/canonical", () => ({ insertCanonicalMessage: vi.fn() }));
vi.mock("@/lib/email/inbound-token", () => ({ getInboundReplyTo: vi.fn() }));
vi.mock("@/lib/email", () => ({ getWorkspaceEmailSender: vi.fn(async () => null) }));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn() }));
vi.mock("@/server/events/emit", () => ({
  persistDomainEvent: vi.fn(async () => ({})),
  publishPersistedDomainEvents: vi.fn(),
}));
vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: vi.fn(async () => ({
    organization: { id: ctx.workspaceId, name: "Auth", slug: "auth" },
    user: { id: ctx.userId, email: "auth@example.test", name: "Auth User", image: null },
    membership: { id: "member", role: ctx.roleKey },
    role: ctx.roleKey,
    roleKey: ctx.roleKey,
    session: {},
  })),
  getWorkspaceContextOrNull: vi.fn(async () => null),
}));

import { deleteCandidateNote, updateCandidateNote } from "./actions";

describe.skipIf(!runPipelineIntegration)("editing and deleting candidate notes (database)", () => {
  let fx: AuthorizationFixture;
  let collaboratorRole: string;
  let authorId: string;
  let otherId: string;

  function actAs(userId: string, roleKey: string) {
    ctx.workspaceId = fx.workspaceId;
    ctx.userId = userId;
    ctx.roleKey = roleKey;
  }

  async function addNote(body = "Original note") {
    const [note] = await db
      .insert(candidateNotes)
      .values({
        workspaceId: fx.workspaceId,
        candidateId: fx.candidateA,
        authorId,
        body,
        // Written a while ago, so an edit is visible in `updatedAt`.
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      })
      .returning({ id: candidateNotes.id });
    return note.id;
  }

  const edit = (noteId: string, body: string) =>
    updateCandidateNote({ candidateId: fx.candidateA, workspaceId: fx.workspaceId, noteId, body });
  const remove = (noteId: string) =>
    deleteCandidateNote({ candidateId: fx.candidateA, workspaceId: fx.workspaceId, noteId });

  async function load(noteId: string) {
    const [row] = await db.select().from(candidateNotes).where(eq(candidateNotes.id, noteId));
    return row;
  }

  beforeAll(async () => {
    fx = await createAuthorizationFixture();
    collaboratorRole = `collab-${randomUUID().slice(0, 8)}`;
    await db.insert(customRoles).values({
      workspaceId: fx.workspaceId,
      key: collaboratorRole,
      name: "Collaborator",
      permissions: ["candidates:view", "collab:write", "jobs:view"],
      scope: { jobAccess: "all", departments: [], regions: [] },
    });
    authorId = fx.users.full;
    otherId = fx.users.scoped;
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("lets the author edit a note, marks it edited and audits it", async () => {
    const noteId = await addNote();
    actAs(authorId, collaboratorRole);
    const result = await edit(noteId, "Reworded note");
    expect(result.success).toBe(true);
    const row = await load(noteId);
    expect(row.body).toBe("Reworded note");
    expect(row.updatedAt.getTime()).toBeGreaterThan(row.createdAt.getTime() + 1000);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "candidate.note_edited", resourceId: noteId }),
    );
  });

  it("refuses another collaborator, for edit and delete, and changes nothing", async () => {
    const noteId = await addNote("Mine");
    actAs(otherId, collaboratorRole);
    expect(await edit(noteId, "Tampered")).toMatchObject({ success: false });
    expect(await remove(noteId)).toMatchObject({ success: false });
    expect((await load(noteId)).body).toBe("Mine");
  });

  it("lets a workspace admin edit and delete any note", async () => {
    const noteId = await addNote("Someone else's");
    actAs(otherId, "admin");
    expect((await edit(noteId, "Moderated")).success).toBe(true);
    expect((await load(noteId)).body).toBe("Moderated");
    expect(await remove(noteId)).toEqual({ success: true });
    expect(await load(noteId)).toBeUndefined();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "candidate.note_deleted", resourceId: noteId }),
    );
  });

  it("lets the author delete their own note", async () => {
    const noteId = await addNote();
    actAs(authorId, collaboratorRole);
    expect(await remove(noteId)).toEqual({ success: true });
    expect(await load(noteId)).toBeUndefined();
  });

  it("does not reach a note through another candidate or an empty body", async () => {
    const noteId = await addNote();
    actAs(authorId, collaboratorRole);
    const wrongCandidate = await updateCandidateNote({
      candidateId: fx.candidateAB,
      workspaceId: fx.workspaceId,
      noteId,
      body: "Moved",
    });
    expect(wrongCandidate.success).toBe(false);
    expect((await edit(noteId, "   ")).success).toBe(false);
    expect((await load(noteId)).body).toBe("Original note");
  });
});
