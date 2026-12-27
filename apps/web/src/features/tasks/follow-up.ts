import "server-only";

import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";

import { ApiError } from "@harly/api";
import {
  activityEvents,
  applications,
  candidates,
  db,
  jobs,
  mailMessages,
  tasks,
  user,
} from "@harly/db";

import { activeMembers, visibleRecords } from "@/features/comms/audience";
import { localDateKey } from "@/features/reports/window";
import { actorHasPermission, jobScopeSql } from "@/features/search/scope";
import type { ActorAccess } from "@/features/workspaces/actor-access";
import { getRolePolicy } from "@/features/workspaces/member-permissions";

import { OPEN_FOLLOW_UP_STATUSES, ownerTimeZoneSql } from "./follow-up-sql";

export type FollowUp = {
  id: string;
  applicationId: string;
  ownerId: string;
  ownerName: string;
  /** `YYYY-MM-DD`, a day in the owner's calendar. */
  dueDate: string | null;
  wakeOnReply: boolean;
  note: string | null;
};

export type FollowUpAssignee = {
  userId: string;
  name: string;
  /** Today in their time zone, `YYYY-MM-DD`. */
  today: string;
};

export type FollowUpErrorKey =
  | "notAllowed"
  | "notFound"
  | "closed"
  | "ownerNoAccess"
  | "pastDate";

const MESSAGES: Record<FollowUpErrorKey, [ConstructorParameters<typeof ApiError>[0], string]> = {
  notAllowed: ["forbidden", "Your role does not allow managing follow-ups."],
  notFound: ["not_found", "Application not found."],
  closed: ["unprocessable", "Follow-ups can only be set on an active application."],
  ownerNoAccess: ["unprocessable", "The follow-up owner cannot see this application."],
  pastDate: ["unprocessable", "The follow-up date is in the past for its owner."],
};

export class FollowUpError extends ApiError {
  constructor(readonly key: FollowUpErrorKey) {
    super(...MESSAGES[key]);
  }
}

type Database = typeof db;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** The application, only if the actor's role and job scope let them see it. */
async function visibleApplication(
  actor: ActorAccess,
  applicationId: string,
  database: Database | Tx,
) {
  if (!actorHasPermission(actor, "candidates:view")) return null;
  const [row] = await database
    .select({
      id: applications.id,
      candidateId: applications.candidateId,
      jobId: applications.jobId,
      status: applications.status,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
    })
    .from(applications)
    .innerJoin(
      candidates,
      and(
        eq(candidates.id, applications.candidateId),
        eq(candidates.workspaceId, actor.workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .innerJoin(
      jobs,
      and(
        eq(jobs.id, applications.jobId),
        eq(jobs.workspaceId, actor.workspaceId),
        isNull(jobs.deletedAt),
      ),
    )
    .where(
      and(
        eq(applications.id, applicationId),
        eq(applications.workspaceId, actor.workspaceId),
        jobScopeSql(actor),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Active members who may own a follow-up on an application of this job. */
async function eligibleOwners(workspaceId: string, jobId: string): Promise<Set<string>> {
  const members = await activeMembers(workspaceId, db);
  const roles = [...new Set(members.map((row) => row.role))];
  const policies = new Map(
    await Promise.all(
      roles.map(async (role) => [role, await getRolePolicy(workspaceId, role)] as const),
    ),
  );
  const readers = members.filter((row) =>
    policies.get(row.role)!.permissions.includes("tasks:read"),
  );
  const visible = await visibleRecords(
    { workspaceId, members: readers, candidateIds: [], jobIds: [], applicationJobIds: [jobId] },
    db,
  );
  return visible.applicationJobs.get(jobId) ?? new Set();
}

/** Refuses to hand a follow-up to someone who cannot see its application. */
export async function assertFollowUpOwner(
  workspaceId: string,
  applicationId: string,
  ownerId: string,
): Promise<void> {
  const [application] = await db
    .select({ jobId: applications.jobId })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.workspaceId, workspaceId)))
    .limit(1);
  if (!application || !(await eligibleOwners(workspaceId, application.jobId)).has(ownerId)) {
    throw new FollowUpError("ownerNoAccess");
  }
}

const dayOf = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;

const openFollowUps = (workspaceId: string, applicationId: string) =>
  and(
    eq(tasks.workspaceId, workspaceId),
    eq(tasks.applicationId, applicationId),
    eq(tasks.kind, "follow_up"),
    isNull(tasks.deletedAt),
    inArray(tasks.status, OPEN_FOLLOW_UP_STATUSES),
  );

/** The open follow-ups of an application, for someone who may see both. */
export async function listFollowUps(
  actor: ActorAccess,
  applicationId: string,
): Promise<FollowUp[]> {
  if (!actorHasPermission(actor, "tasks:read")) return [];
  if (!(await visibleApplication(actor, applicationId, db))) return [];
  const rows = await db
    .select({
      id: tasks.id,
      ownerId: tasks.ownerId,
      ownerName: user.name,
      dueDate: tasks.dueDate,
      wakeOn: tasks.wakeOn,
      note: tasks.description,
    })
    .from(tasks)
    .innerJoin(user, eq(user.id, tasks.ownerId))
    .where(openFollowUps(actor.workspaceId, applicationId))
    .orderBy(asc(tasks.dueDate), asc(tasks.createdAt));
  return rows.map(({ wakeOn, dueDate, ...row }) => ({
    ...row,
    applicationId,
    dueDate: dayOf(dueDate),
    wakeOnReply: wakeOn === "candidate_reply",
  }));
}

export type FollowUpState =
  | { status: "closed" }
  | {
      status: "open";
      followUps: FollowUp[];
      assignees: FollowUpAssignee[];
      /** The last message with the candidate is ours, so waking suits it. */
      awaitingReply: boolean;
    };

/** Everything the follow-up form needs, or `closed` when none may be set. */
export async function getFollowUpState(
  actor: ActorAccess,
  applicationId: string,
  now = new Date(),
): Promise<FollowUpState> {
  if (!actorHasPermission(actor, "tasks:write")) throw new FollowUpError("notAllowed");
  const application = await visibleApplication(actor, applicationId, db);
  if (!application) throw new FollowUpError("notFound");
  if (application.status !== "active") return { status: "closed" };

  const eligible = await eligibleOwners(actor.workspaceId, application.jobId);
  const [followUps, assignees, [lastMessage]] = await Promise.all([
    listFollowUps(actor, applicationId),
    eligible.size === 0
      ? []
      : db
          .select({
            userId: user.id,
            name: user.name,
            zone: ownerTimeZoneSql(actor.workspaceId, user.id),
          })
          .from(user)
          .where(inArray(user.id, [...eligible]))
          .orderBy(asc(user.name)),
    db
      .select({ direction: mailMessages.direction })
      .from(mailMessages)
      .where(
        and(
          eq(mailMessages.workspaceId, actor.workspaceId),
          eq(mailMessages.candidateId, application.candidateId),
        ),
      )
      .orderBy(desc(mailMessages.receivedAt))
      .limit(1),
  ]);
  return {
    status: "open",
    followUps,
    assignees: assignees.map(({ zone, ...row }) => ({ ...row, today: localDateKey(now, zone) })),
    awaitingReply: lastMessage?.direction === "outbound",
  };
}

export type SetFollowUpInput = {
  applicationId: string;
  /** `YYYY-MM-DD` in the owner's calendar. */
  dueDate: string;
  wakeOnReply?: boolean;
  note?: string | null;
  /** Default: the actor. */
  ownerId?: string;
};

export type SetFollowUpResult = { followUp: FollowUp; created: boolean; changed: boolean };

/**
 * Create or replace the one open follow-up of this application and owner.
 * Repeating a call changes nothing; two writers are serialized on the
 * application row and the last one wins.
 */
export async function setFollowUp(
  actor: ActorAccess,
  input: SetFollowUpInput,
  options: { title?: (candidateName: string) => string; now?: Date } = {},
): Promise<SetFollowUpResult> {
  if (!actorHasPermission(actor, "tasks:write")) throw new FollowUpError("notAllowed");
  const ownerId = input.ownerId ?? actor.userId;
  const application = await visibleApplication(actor, input.applicationId, db);
  if (!application) throw new FollowUpError("notFound");
  if (!(await eligibleOwners(actor.workspaceId, application.jobId)).has(ownerId)) {
    throw new FollowUpError("ownerNoAccess");
  }

  const dueDate = new Date(`${input.dueDate}T00:00:00.000Z`);
  const note = input.note?.trim() || null;
  const wakeOn = input.wakeOnReply ? ("candidate_reply" as const) : null;
  const now = options.now ?? new Date();

  return db.transaction(async (tx) => {
    // Closing the application takes the same lock, so neither slips past the other.
    const [locked] = await tx
      .select({ status: applications.status })
      .from(applications)
      .where(
        and(
          eq(applications.id, input.applicationId),
          eq(applications.workspaceId, actor.workspaceId),
        ),
      )
      .for("update");
    if (locked?.status !== "active") throw new FollowUpError("closed");

    const [existing] = await tx
      .select()
      .from(tasks)
      .where(and(openFollowUps(actor.workspaceId, input.applicationId), eq(tasks.ownerId, ownerId)))
      .orderBy(asc(tasks.createdAt))
      .limit(1)
      .for("update");

    if (dayOf(existing?.dueDate ?? null) !== input.dueDate) {
      const [{ zone } = { zone: "UTC" }] = await tx
        .select({ zone: ownerTimeZoneSql(actor.workspaceId, user.id) })
        .from(user)
        .where(eq(user.id, ownerId));
      if (input.dueDate < localDateKey(now, zone)) throw new FollowUpError("pastDate");
    }

    const unchanged =
      existing &&
      dayOf(existing.dueDate) === input.dueDate &&
      existing.wakeOn === wakeOn &&
      existing.description === note;
    let row = existing;
    if (!existing) {
      const name = `${application.firstName} ${application.lastName}`.trim();
      [row] = await tx
        .insert(tasks)
        .values({
          workspaceId: actor.workspaceId,
          kind: "follow_up",
          title: options.title?.(name) ?? `Follow up with ${name}`,
          description: note,
          dueDate,
          wakeOn,
          ownerId,
          candidateId: application.candidateId,
          applicationId: application.id,
          jobId: application.jobId,
          createdById: actor.userId,
        })
        .returning();
    } else if (!unchanged) {
      [row] = await tx
        .update(tasks)
        .set({ dueDate, wakeOn, description: note, updatedAt: now })
        .where(eq(tasks.id, existing.id))
        .returning();
    }
    if (!unchanged) {
      await tx.insert(activityEvents).values({
        workspaceId: actor.workspaceId,
        actorId: actor.userId,
        entityType: "task",
        entityId: row!.id,
        type: existing ? "task.updated" : "task.created",
        metadata: { taskId: row!.id },
      });
    }
    const [owner] = await tx.select({ name: user.name }).from(user).where(eq(user.id, ownerId));
    return {
      followUp: {
        id: row!.id,
        applicationId: application.id,
        ownerId,
        ownerName: owner!.name,
        dueDate: input.dueDate,
        wakeOnReply: wakeOn !== null,
        note,
      },
      created: !existing,
      changed: !unchanged,
    };
  });
}

/**
 * Finish (done) or remove (canceled) open follow-ups of an application: one by
 * id, or everything one owner holds. Already closed is not an error.
 */
export async function closeFollowUps(
  actor: ActorAccess,
  input: {
    applicationId: string;
    outcome: "completed" | "canceled";
  } & ({ taskId: string; ownerId?: never } | { ownerId: string; taskId?: never }),
): Promise<{ closed: number }> {
  if (!actorHasPermission(actor, "tasks:write")) throw new FollowUpError("notAllowed");
  if (!(await visibleApplication(actor, input.applicationId, db))) {
    throw new FollowUpError("notFound");
  }
  const now = new Date();
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(tasks)
      .set({
        status: input.outcome,
        // A canceled task with a completion time was closed with its application.
        completedAt: input.outcome === "completed" ? now : null,
        updatedAt: now,
      })
      .where(
        and(
          openFollowUps(actor.workspaceId, input.applicationId),
          input.taskId !== undefined
            ? eq(tasks.id, input.taskId)
            : eq(tasks.ownerId, input.ownerId),
        ),
      )
      .returning({ id: tasks.id });
    if (rows.length > 0) {
      await tx.insert(activityEvents).values(
        rows.map((row) => ({
          workspaceId: actor.workspaceId,
          actorId: actor.userId,
          entityType: "task" as const,
          entityId: row.id,
          type: input.outcome === "completed" ? "task.completed" : "task.updated",
          metadata: { taskId: row.id },
        })),
      );
    }
    return { closed: rows.length };
  });
}
