import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";

import {
  applications,
  candidateFacingStageName,
  candidates,
  db,
  jobStages,
  jobs,
  organization,
  user,
  workspaceSettings,
} from "@harly/db";

export type ApplicationEmailState = {
  applicationId: string;
  candidateId: string;
  status: "active" | "hired" | "rejected" | "withdrawn";
  stageId: string;
  /** Internal stage name. Never put this in a candidate email. */
  stageName: string;
  /** The stage name a candidate may see. */
  candidateStageName: string;
  jobTitle: string;
  companyName: string;
  /** False when the workspace hides application status from candidates. */
  showApplicationStatus: boolean;
};

/** Current state of an application as the delivery of a queued email must see it. */
export async function loadApplicationEmailState(
  workspaceId: string,
  applicationId: string,
  database: typeof db = db,
): Promise<ApplicationEmailState | null> {
  const [row] = await database
    .select({
      applicationId: applications.id,
      candidateId: applications.candidateId,
      status: applications.status,
      stageId: jobStages.id,
      stageName: jobStages.name,
      stagePublicName: jobStages.publicName,
      jobTitle: jobs.title,
      companyName: organization.name,
      showApplicationStatus: workspaceSettings.portalShowApplicationStatus,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(eq(jobs.id, applications.jobId), eq(jobs.workspaceId, workspaceId), isNull(jobs.deletedAt)),
    )
    .innerJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .innerJoin(organization, eq(organization.id, applications.workspaceId))
    .leftJoin(workspaceSettings, eq(workspaceSettings.organizationId, applications.workspaceId))
    .where(and(eq(applications.workspaceId, workspaceId), eq(applications.id, applicationId)))
    .limit(1);
  if (!row) return null;
  return {
    applicationId: row.applicationId,
    candidateId: row.candidateId,
    status: row.status,
    stageId: row.stageId,
    stageName: row.stageName,
    candidateStageName: candidateFacingStageName({
      name: row.stageName,
      publicName: row.stagePublicName,
    }),
    jobTitle: row.jobTitle,
    companyName: row.companyName,
    showApplicationStatus: row.showApplicationStatus !== false,
  };
}

/** Display name of the person whose action queued an email, for the `sender_name` variable. */
export async function loadActorName(
  actorId: string | null,
  database: typeof db = db,
): Promise<string | null> {
  if (!actorId) return null;
  const [row] = await database
    .select({ name: user.name })
    .from(user)
    .where(eq(user.id, actorId))
    .limit(1);
  return row?.name?.trim() || null;
}

/**
 * The email language a teammate saved under Account, or null when they never
 * chose one (or the address is not a teammate's). Read at delivery, not queued:
 * a teammate's email always follows their current choice.
 */
export async function loadTeamMemberEmailLocale(
  email: string,
  database: typeof db = db,
): Promise<string | null> {
  const [row] = await database
    .select({ preferredEmailLocale: user.preferredEmailLocale })
    .from(user)
    .where(sql`lower(${user.email}) = ${email.trim().toLowerCase()}`)
    .limit(1);
  return row?.preferredEmailLocale ?? null;
}

export type PipelineEmailVerdict = { send: true } | { send: false; note: string };

/**
 * Whether a queued stage or rejection email still describes the application.
 * An email is only sent while the thing it announces is still true: a stage
 * email for a stage the candidate has since left, or a rejection for an
 * application that was reactivated, would tell the candidate something false.
 */
export function judgePipelineEmail(input: {
  type: "stage" | "rejected";
  application: Pick<ApplicationEmailState, "status" | "stageId" | "stageName"> | null;
  announced: { stageId?: string | null; stageName?: string | null };
}): PipelineEmailVerdict {
  const { application } = input;
  if (!application) {
    return { send: false, note: "Not sent: the application no longer exists." };
  }
  if (input.type === "rejected") {
    return application.status === "rejected"
      ? { send: true }
      : { send: false, note: "Not sent: the application is no longer rejected." };
  }
  if (application.status !== "active") {
    return {
      send: false,
      note: "Not sent: the application is no longer active, so the stage update is out of date.",
    };
  }
  const sameStage = input.announced.stageId
    ? input.announced.stageId === application.stageId
    : (input.announced.stageName ?? "").trim().toLowerCase() ===
      application.stageName.trim().toLowerCase();
  return sameStage
    ? { send: true }
    : { send: false, note: "Not sent: the candidate has since moved to another stage." };
}

/** First word of a full name, so every email greets a candidate the same way. */
export function greetingName(fullName: string | null | undefined): string {
  return (fullName ?? "").trim().split(/\s+/)[0] ?? "";
}
