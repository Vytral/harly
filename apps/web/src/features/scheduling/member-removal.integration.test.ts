import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  db,
  interviewerAvailability,
  interviewerAvailabilityExceptions,
  member,
  session as authSession,
  workspaceSettings,
} from "@harly/db";

import { createInterviewFixture, type InterviewFixture } from "@/features/interviews/test-fixture";
import { runPipelineIntegration } from "@/test-support/pipeline-fixture";

const session = vi.hoisted(() => ({ context: {} as Record<string, unknown> }));

vi.mock("@/features/workspaces/context", () => ({
  getWorkspaceContext: async () => session.context,
  getWorkspaceContextOrNull: async () => session.context,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getTranslations: async () => (key: string) => key }));

import { leaveWorkspaceAction, removeWorkspaceMemberAction } from "@/features/workspaces/actions";

describe.skipIf(!runPipelineIntegration)("leaving a workspace removes interview availability", () => {
  let fx: InterviewFixture;

  const actAs = (userId: string, roleKey: string) => {
    session.context = {
      organization: { id: fx.workspaceId },
      user: { id: userId, email: "fixture@example.test" },
      session: { token: "fixture-session" },
      role: roleKey,
      roleKey,
    };
  };
  async function withAvailability() {
    const userId = await fx.addMember();
    const owner = { workspaceId: fx.workspaceId, userId };
    await db.insert(interviewerAvailability).values(owner);
    await db
      .insert(interviewerAvailabilityExceptions)
      .values({ ...owner, dateFrom: "2027-03-01", dateTo: "2027-03-02", kind: "off" });
    return userId;
  }
  const rowsOf = async (userId: string) =>
    (await db.$count(interviewerAvailability, eq(interviewerAvailability.userId, userId))) +
    (await db.$count(
      interviewerAvailabilityExceptions,
      eq(interviewerAvailabilityExceptions.userId, userId),
    ));

  beforeAll(async () => {
    fx = await createInterviewFixture();
  });

  afterAll(async () => {
    await fx?.cleanup();
  });

  it("when a member is removed", async () => {
    const userId = await withAvailability();
    const [row] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, fx.workspaceId), eq(member.userId, userId)));
    actAs(fx.userId, "owner");
    const form = new FormData();
    form.set("memberId", row.id);
    await expect(removeWorkspaceMemberAction({ success: false }, form)).resolves.toEqual({ success: true });
    expect(await rowsOf(userId)).toBe(0);
  });

  it("signs the removed person out of this workspace only, and offers a new link", async () => {
    const userId = await fx.addMember();
    const [row] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, fx.workspaceId), eq(member.userId, userId)));
    const signedInTo = async (activeOrganizationId: string | null) => {
      const token = randomUUID();
      await db.insert(authSession).values({
        id: token, token, userId, activeOrganizationId,
        expiresAt: new Date(Date.now() + 3_600_000), createdAt: new Date(), updatedAt: new Date(),
      });
      return token;
    };
    await signedInTo(fx.workspaceId);
    await signedInTo(null);
    const elsewhere = await signedInTo("another-workspace");
    await db
      .insert(workspaceSettings)
      .values({ organizationId: fx.workspaceId, inviteLinkEnabled: true, inviteLinkToken: randomUUID() })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: { inviteLinkEnabled: true, inviteLinkToken: randomUUID() } });
    await db
      .update(member)
      .set({ role: "owner" })
      .where(and(eq(member.organizationId, fx.workspaceId), eq(member.userId, fx.userId)));
    actAs(fx.userId, "owner");
    const form = new FormData();
    form.set("memberId", row!.id);

    await expect(removeWorkspaceMemberAction({ success: false }, form)).resolves.toEqual({
      success: true,
      offerNewInviteLink: true,
    });
    const left = await db.select({ token: authSession.token }).from(authSession).where(eq(authSession.userId, userId));
    expect(left.map((entry) => entry.token)).toEqual([elsewhere]);
  });

  it("when a member leaves", async () => {
    const userId = await withAvailability();
    actAs(userId, "interviewer");
    await expect(leaveWorkspaceAction()).resolves.toEqual({ success: true });
    expect(await rowsOf(userId)).toBe(0);
  });
});
