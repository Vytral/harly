import "server-only";

import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import { applications, candidates, db, jobs, organization, type CandidateLink } from "@harly/db";

import { pendingRejectionNotices } from "@/features/portal/rejection-visibility";
import { enqueueEmailOutbox, processEmailOutbox } from "@/lib/email/outbox-processor";
import { pseudonymize, passesPortalRateLimit } from "@/lib/portal-rate-limit";

import { candidateAt, emailEntryAllowed, isCredentialless } from "./first-entry";

const DAY_MS = 86_400_000;

async function queue(workspaceId: string, kind: string, payload: Record<string, unknown>, dedupeKey: string) {
  const id = await enqueueEmailOutbox(workspaceId, kind, payload, dedupeKey);
  await processEmailOutbox({ workspaceId, ids: [id] });
}

/**
 * Tells the owner of an address that applied again that the first application is
 * there, at most once a day per job. The visitor who submitted the form learns
 * nothing: call it after the response.
 */
export async function sendAlreadyAppliedNotice(input: {
  workspaceId: string;
  jobId: string;
  email: string;
}): Promise<void> {
  const { workspaceId, jobId } = input;
  const email = input.email.trim().toLowerCase();
  const allowed = await passesPortalRateLimit(
    `already-applied:${workspaceId}:${jobId}:${pseudonymize(`email:${email}`)}`,
    [{ limit: 1, windowMs: DAY_MS }],
  );
  if (!allowed) return;
  const rows = await db
    .select({
      applicationId: applications.id,
      status: applications.status,
      candidateId: candidates.id,
      email: candidates.email,
      jobTitle: jobs.title,
      workspaceName: organization.name,
    })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .innerJoin(organization, eq(organization.id, applications.workspaceId))
    .where(
      and(
        eq(applications.workspaceId, workspaceId),
        eq(applications.jobId, jobId),
        sql`lower(${candidates.email}) = ${email}`,
        isNull(candidates.deletedAt),
        inArray(applications.status, ["active", "hired", "rejected"]),
      ),
    )
    .orderBy(desc(applications.appliedAt));
  // The application they see as open: a rejection they were not told of counts.
  const held = await pendingRejectionNotices(
    workspaceId,
    rows.filter((row) => row.status === "rejected").map((row) => row.applicationId),
  );
  const open = rows.find((row) => row.status !== "rejected" || held.has(row.applicationId));
  if (!open) return;
  await queue(
    workspaceId,
    "application.already_received",
    {
      candidateId: open.candidateId,
      candidateEmail: open.email,
      applicationId: open.applicationId,
      jobTitle: open.jobTitle,
      workspaceName: open.workspaceName,
    },
    `already-received:${open.applicationId}:${Date.now()}`,
  );
}

/**
 * Replaces a used or expired first-entry link, only ever by email to the address
 * it was sent to. Silent about why nothing was sent.
 */
export async function renewFirstEntry(link: CandidateLink): Promise<void> {
  const { workspaceId, candidateId, applicationId } = link;
  if (!candidateId) return;
  const candidate = await candidateAt(workspaceId, candidateId, { emailHash: link.data.emailHash });
  if (!candidate) return;
  if (!(await emailEntryAllowed(workspaceId)) || !(await isCredentialless(candidateId))) return;
  const allowed = await passesPortalRateLimit(
    `first-entry-renew:${workspaceId}:${pseudonymize(`email:${candidate.email.toLowerCase()}`)}`,
    [{ limit: 3, windowMs: 60 * 60_000 }],
  );
  if (!allowed) return;
  const [workspace] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  await queue(
    workspaceId,
    "candidate.first_entry_link",
    {
      candidateId,
      candidateEmail: candidate.email,
      applicationId,
      workspaceName: workspace?.name,
    },
    `first-entry-renew:${link.id}:${Date.now()}`,
  );
}
