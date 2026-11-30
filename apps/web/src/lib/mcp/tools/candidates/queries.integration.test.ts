import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db, scorecards } from "@harly/db";

import { addMember, removeUsers } from "@/test-support/member-fixture";
import {
  createPipelineFixture,
  runPipelineIntegration,
  type PipelineFixture,
} from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));

import { compareApplications } from "./queries";

const INTERVIEWER = ["candidates:view", "collab:write", "interviews:feedback"] as const;
const RECRUITER = [...INTERVIEWER, "jobs:edit"] as const;

describe.skipIf(!runPipelineIntegration)("compareApplications and blind feedback (database)", () => {
  let fx: PipelineFixture;
  let applicationId: string;
  let candidateId: string;
  let teammate: string;
  let interviewer: string;
  const users: string[] = [];

  const ratingCounts = async (
    viewer: { userId: string; permissions: readonly (typeof RECRUITER)[number][] },
  ) => {
    const { ratings } = await compareApplications({ workspaceId: fx.workspaceId, ...viewer }, [applicationId]);
    return Object.fromEntries(ratings.map((row) => [row.rating, Number(row.total)]));
  };

  beforeAll(async () => {
    fx = await createPipelineFixture();
    ({ applicationId, candidateId } = await fx.addApplication({ stageId: fx.stages.applied!.id }));
    teammate = await addMember(fx.workspaceId, "interviewer", "teammate");
    interviewer = await addMember(fx.workspaceId, "interviewer", "interviewer");
    users.push(teammate, interviewer);
    await db.insert(scorecards).values({
      workspaceId: fx.workspaceId,
      candidateId,
      applicationId,
      authorId: teammate,
      rating: "strong",
    });
  });

  afterAll(async () => {
    await fx?.cleanup();
    await removeUsers(users);
  });

  it("does not count other people's ratings until the viewer has submitted their own", async () => {
    expect(await ratingCounts({ userId: interviewer, permissions: INTERVIEWER })).toEqual({});
    // The author sees their own rating.
    expect(await ratingCounts({ userId: teammate, permissions: INTERVIEWER })).toEqual({ strong: 1 });
    // Roles that edit jobs always see the full picture.
    expect(await ratingCounts({ userId: interviewer, permissions: RECRUITER })).toEqual({ strong: 1 });

    await db.insert(scorecards).values({
      workspaceId: fx.workspaceId,
      candidateId,
      applicationId,
      authorId: interviewer,
      rating: "weak",
    });
    expect(await ratingCounts({ userId: interviewer, permissions: INTERVIEWER })).toEqual({ strong: 1, weak: 1 });
  });
});
