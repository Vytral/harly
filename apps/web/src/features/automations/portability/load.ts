import "server-only";

import { and, asc, eq, isNull, notExists, notInArray } from "drizzle-orm";

import {
  db,
  documentAssociations,
  documents,
  effectiveStageKind,
  emailTemplates,
  interviewTemplates,
  jobs,
  jobStages,
  member,
  rejectionReasons,
  user,
  workflowDocumentTemplates,
  workspaceSecrets,
} from "@harly/db";

import { DEFAULT_REJECTION_REASONS } from "@/features/rejection-reasons/shared";
import { actorHasPermission, jobScopeSql, type WorkspaceSearchActor } from "@/features/search/scope";

import type { Directory, Entry } from "./directory";

const byName = (entries: Entry[]) => entries.sort((a, b) => a.label.localeCompare(b.label));

/** The records the actor may point an automation at, in their own workspace. */
export async function loadDirectory(actor: WorkspaceSearchActor): Promise<Directory> {
  const workspaceId = actor.workspaceId;
  const [members, jobRows, stageRows, emails, templates, files, interviewTypes, reasons, secrets] = await Promise.all([
    db
      .select({ id: user.id, label: user.name, kind: member.role })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(eq(member.organizationId, workspaceId)),
    db
      .select({ id: jobs.id, label: jobs.title })
      .from(jobs)
      .where(and(eq(jobs.workspaceId, workspaceId), isNull(jobs.deletedAt), jobScopeSql(actor))),
    db
      .select({ id: jobStages.id, label: jobStages.name, kind: jobStages.kind, job: jobs.title })
      .from(jobStages)
      .innerJoin(jobs, eq(jobs.id, jobStages.jobId))
      .where(
        and(
          eq(jobStages.workspaceId, workspaceId),
          isNull(jobStages.archivedAt),
          isNull(jobs.deletedAt),
          jobScopeSql(actor),
        ),
      )
      .orderBy(asc(jobs.title), asc(jobStages.order)),
    db
      .select({ id: emailTemplates.id, label: emailTemplates.name })
      .from(emailTemplates)
      .where(eq(emailTemplates.workspaceId, workspaceId)),
    db
      .select({
        id: workflowDocumentTemplates.id,
        name: workflowDocumentTemplates.name,
        title: workflowDocumentTemplates.title,
        body: workflowDocumentTemplates.body,
        format: workflowDocumentTemplates.format,
      })
      .from(workflowDocumentTemplates)
      .where(and(eq(workflowDocumentTemplates.workspaceId, workspaceId), isNull(workflowDocumentTemplates.archivedAt))),
    actorHasPermission(actor, "documents:read")
      ? db
          .select({ id: documents.id, label: documents.name, checksum: documents.checksum })
          .from(documents)
          .where(
            and(
              eq(documents.workspaceId, workspaceId),
              eq(documents.status, "active"),
              eq(documents.mimeType, "application/pdf"),
              // A file of a candidate or an offer often carries their name.
              notExists(
                db
                  .select({ id: documentAssociations.id })
                  .from(documentAssociations)
                  .where(
                    and(
                      eq(documentAssociations.documentId, documents.id),
                      notInArray(documentAssociations.targetType, ["workspace", "job"]),
                    ),
                  ),
              ),
            ),
          )
      : [],
    db
      .select({ id: interviewTemplates.id, label: interviewTemplates.name })
      .from(interviewTemplates)
      .where(and(eq(interviewTemplates.workspaceId, workspaceId), isNull(interviewTemplates.archivedAt))),
    db
      .select({ id: rejectionReasons.code, label: rejectionReasons.label, archivedAt: rejectionReasons.archivedAt })
      .from(rejectionReasons)
      .where(eq(rejectionReasons.workspaceId, workspaceId)),
    actorHasPermission(actor, "integrations:manage")
      ? db
          .select({ name: workspaceSecrets.name })
          .from(workspaceSecrets)
          .where(eq(workspaceSecrets.workspaceId, workspaceId))
      : [],
  ]);

  const stages = stageRows.map((row) => ({
    id: row.id,
    label: row.label,
    job: row.job,
    kind: effectiveStageKind({ kind: row.kind, name: row.label }),
  }));
  // A step that names a stage runs by that name on every job, so a name means a
  // kind only when all its stages agree.
  const names = new Map<string, Set<string>>();
  for (const stage of stages) names.set(stage.label, (names.get(stage.label) ?? new Set()).add(stage.kind));

  return {
    member: byName(members),
    job: byName(jobRows),
    stage: stages,
    stageName: byName(
      [...names].map(([name, kinds]) => ({ id: name, label: name, kind: kinds.size === 1 ? [...kinds][0] : null })),
    ),
    emailTemplate: byName(emails),
    documentTemplate: byName(
      templates.map((row) => {
        const snapshot = row as NonNullable<Entry["snapshot"]>;
        return { id: snapshot.id, label: snapshot.name, snapshot };
      }),
    ),
    document: byName(files),
    interviewType: byName(interviewTypes),
    // The default reasons are only stored once a workspace first opens them.
    rejectionReason: byName([
      ...reasons.filter((reason) => !reason.archivedAt).map(({ id, label }) => ({ id, label })),
      ...DEFAULT_REJECTION_REASONS.filter((entry) => !reasons.some((reason) => reason.id === entry.code)).map(
        (entry) => ({ id: entry.code, label: entry.label }),
      ),
    ]),
    secret: byName(secrets.map(({ name }) => ({ id: name, label: name }))),
  };
}
