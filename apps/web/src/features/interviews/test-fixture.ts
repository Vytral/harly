import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import { db, member, user } from "@harly/db";

import {
  createPipelineFixture,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

/** Synthetic workspace with an active application and a few interviewers, for interview integration tests. */
export type InterviewFixture = PipelineFixture & {
  applicationId: string;
  candidateId: string;
  /** Add a workspace member who can be an interviewer. */
  addMember: (input?: { role?: string; status?: "active" | "inactive" | "suspended" }) => Promise<string>;
};

export async function createInterviewFixture(): Promise<InterviewFixture> {
  const base = await createPipelineFixture();
  const { applicationId, candidateId } = await base.addApplication({
    stageId: base.stages.interview!.id,
  });
  const created: string[] = [];

  // The acting user is a member too.
  await db.insert(member).values({
    id: randomUUID(),
    organizationId: base.workspaceId,
    userId: base.userId,
    role: "owner",
    createdAt: new Date(),
  });

  return {
    ...base,
    applicationId,
    candidateId,
    async addMember(input = {}) {
      const id = `interviewer-${randomUUID().slice(0, 8)}`;
      await db.insert(user).values({
        id,
        name: `Interviewer ${id.slice(-4)}`,
        email: `${id}@example.test`,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await db.insert(member).values({
        id: randomUUID(),
        organizationId: base.workspaceId,
        userId: id,
        role: input.role ?? "interviewer",
        status: input.status ?? "active",
        createdAt: new Date(),
      });
      created.push(id);
      return id;
    },
    async cleanup() {
      await base.cleanup();
      for (const id of created) {
        await db.delete(user).where(eq(user.id, id));
      }
    },
  };
}
