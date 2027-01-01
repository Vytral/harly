import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";

import {
  applications,
  candidateNotes,
  candidates,
  db,
  documentAssociations,
  documents,
  emailOutbox,
  interviewParticipants,
  interviews,
  mailThreads,
  member,
  offers,
  tasks,
  user as users,
} from "@harly/db";
import { OFFER_DOCUMENT_TARGET_TYPES } from "@harly/db/document-targets";

import { visibleRecords, type ActiveMember } from "@/features/comms/audience";

/**
 * A notice is written once and read for months. What it names is judged again
 * here, against what the reader may open today: a record they lost access to,
 * or one that was deleted or anonymized, must not be named to them any more.
 */

export type NoticeSubject = {
  id: string;
  type: string;
  href: string | null;
  metadata: unknown;
  dedupeKey: string | null;
};

type Refs = {
  candidates: string[];
  applications: string[];
  jobs: string[];
  threads: string[];
  documents: string[];
  interviews: string[];
  offers: string[];
  tasks: string[];
  notes: string[];
  /** Delivery problems quote the address. */
  recipient: string | null;
  outboxId: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (value: unknown): string[] =>
  typeof value === "string" && UUID.test(value) ? [value.toLowerCase()] : [];
const record = (value: unknown) =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

export function noticeRefs(row: NoticeSubject): Refs {
  const metadata = record(row.metadata);
  const url = new URL(row.href ?? "/", "http://harly.invalid");
  const segment = (prefix: string) =>
    url.pathname.startsWith(prefix) ? uuid(url.pathname.slice(prefix.length).split("/")[0]) : [];
  const applicationIds = Array.isArray(metadata.applicationIds) ? metadata.applicationIds : [];
  const matches = Array.isArray(metadata.matches) ? metadata.matches : [];
  return {
    candidates: [
      ...segment("/dashboard/candidates/"),
      ...uuid(metadata.candidateId),
      ...matches.flatMap((match) => uuid(record(match).candidateId)),
    ],
    applications: [
      ...uuid(url.searchParams.get("application")),
      ...uuid(metadata.applicationId),
      // A notice about several says how many, not who.
      ...(applicationIds.length === 1 ? uuid(applicationIds[0]) : []),
    ],
    jobs: [
      ...segment("/dashboard/jobs/"),
      ...uuid(url.searchParams.get("jobId")),
      ...uuid(metadata.jobId),
    ],
    threads: [...uuid(url.searchParams.get("thread")), ...uuid(metadata.threadId)],
    documents: [...segment("/dashboard/documents/"), ...uuid(metadata.documentId)],
    interviews: uuid(metadata.interviewId),
    offers: uuid(metadata.offerId),
    // The one notice whose text is a task's and that carries no other id.
    tasks: row.type === "task.assigned" ? uuid(row.dedupeKey?.split(":")[1]) : [],
    notes: row.type === "note.mentioned" ? uuid(metadata.noteId) : [],
    recipient: row.type.startsWith("email.")
      ? (String(record(record(metadata.copy).values).recipient ?? "").trim().toLowerCase() || null)
      : null,
    outboxId: uuid(metadata.outboxId)[0] ?? null,
  };
}

type Subject = { candidateId: string | null; jobId: string | null };

const unique = (values: readonly (string | null | undefined)[]) => [
  ...new Set(values.filter((value): value is string => Boolean(value))),
];
const byId = <T extends { id: string }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));
const many = async <T>(ids: string[], read: () => Promise<T[]>) => (ids.length ? read() : []);

export type NoticeJudgement = {
  /** Notices whose text the reader may no longer see. */
  hidden: Set<string>;
  /** For the others: the candidate records each one is about, merged ones included. */
  about: Map<string, string[]>;
};

/** The ids of the notices whose text the reader may no longer see. */
export async function hiddenNotices(
  viewer: { workspaceId: string; userId: string; role: string },
  rows: readonly NoticeSubject[],
): Promise<Set<string>> {
  return (await judgeNotices(viewer, rows)).hidden;
}

/** The same judgement, with who each visible notice is about. */
export async function judgeNotices(
  viewer: { workspaceId: string; userId: string; role: string },
  rows: readonly NoticeSubject[],
): Promise<NoticeJudgement> {
  const { workspaceId } = viewer;
  const refs = rows.map(noticeRefs);
  const all = (pick: (ref: Refs) => string[]) => unique(refs.flatMap(pick));

  const interviewIds = all((ref) => ref.interviews);
  const offerIds = all((ref) => ref.offers);
  const threadIds = all((ref) => ref.threads);
  const taskIds = all((ref) => ref.tasks);
  const documentIds = all((ref) => ref.documents);
  const noteIds = all((ref) => ref.notes);
  const outboxIds = unique(refs.map((ref) => (ref.recipient ? ref.outboxId : null)));
  const addresses = unique(refs.map((ref) => ref.recipient));

  const [interviewRows, offerRows, threadRows, taskRows, documentRows, noteRows, outboxRows] =
    await Promise.all([
      many(interviewIds, () =>
        db
          .select({ id: interviews.id, candidateId: interviews.candidateId, jobId: interviews.jobId })
          .from(interviews)
          .where(and(eq(interviews.workspaceId, workspaceId), inArray(interviews.id, interviewIds))),
      ),
      many(offerIds, () =>
        db
          .select({ id: offers.id, candidateId: offers.candidateId, jobId: offers.jobId })
          .from(offers)
          .where(and(eq(offers.workspaceId, workspaceId), inArray(offers.id, offerIds))),
      ),
      many(threadIds, () =>
        db
          .select({
            id: mailThreads.id,
            candidateId: mailThreads.candidateId,
            applicationId: mailThreads.applicationId,
          })
          .from(mailThreads)
          .where(and(eq(mailThreads.workspaceId, workspaceId), inArray(mailThreads.id, threadIds))),
      ),
      many(taskIds, () =>
        db
          .select({
            id: tasks.id,
            candidateId: tasks.candidateId,
            applicationId: tasks.applicationId,
            jobId: tasks.jobId,
          })
          .from(tasks)
          .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.id, taskIds))),
      ),
      many(documentIds, () =>
        db
          .select({
            id: documents.id,
            targetType: documentAssociations.targetType,
            targetId: documentAssociations.targetId,
          })
          .from(documents)
          .leftJoin(documentAssociations, eq(documentAssociations.documentId, documents.id))
          .where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, documentIds))),
      ),
      many(noteIds, () =>
        db
          .select({ id: candidateNotes.id })
          .from(candidateNotes)
          .where(and(eq(candidateNotes.workspaceId, workspaceId), inArray(candidateNotes.id, noteIds))),
      ),
      many(outboxIds, () =>
        db
          .select({ id: emailOutbox.id, candidateId: emailOutbox.candidateId })
          .from(emailOutbox)
          .where(and(eq(emailOutbox.workspaceId, workspaceId), inArray(emailOutbox.id, outboxIds))),
      ),
    ]);

  // A document filed under an offer (its letters) is about that offer's candidate.
  const offerDocument = (row: { targetType: string | null }) =>
    (OFFER_DOCUMENT_TARGET_TYPES as readonly string[]).includes(row.targetType ?? "");
  const letterOfferIds = unique(documentRows.map((row) => (offerDocument(row) ? row.targetId : null)));
  const letterOffers = await many(letterOfferIds, () =>
    db
      .select({ id: offers.id, candidateId: offers.candidateId, jobId: offers.jobId })
      .from(offers)
      .where(and(eq(offers.workspaceId, workspaceId), inArray(offers.id, letterOfferIds))),
  );

  const applicationIds = unique([
    ...all((ref) => ref.applications),
    ...threadRows.map((row) => row.applicationId),
    ...taskRows.map((row) => row.applicationId),
    ...documentRows.map((row) => (row.targetType === "application" ? row.targetId : null)),
  ]);
  const applicationRows = await many(applicationIds, () =>
    db
      .select({ id: applications.id, candidateId: applications.candidateId, jobId: applications.jobId })
      .from(applications)
      .where(and(eq(applications.workspaceId, workspaceId), inArray(applications.id, applicationIds))),
  );

  const addressed = await many(addresses, () =>
    db
      .select({ id: candidates.id, email: sql<string>`lower(${candidates.email})` })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, workspaceId),
          inArray(sql`lower(${candidates.email})`, addresses),
        ),
      ),
  );
  const colleagues = new Set(
    (
      await many(addresses, () =>
        db
          .select({ email: sql<string>`lower(${users.email})` })
          .from(member)
          .innerJoin(users, eq(users.id, member.userId))
          .where(
            and(
              eq(member.organizationId, workspaceId),
              inArray(sql`lower(${users.email})`, addresses),
            ),
          ),
      )
    ).map((row) => row.email),
  );

  // A record merged into another is judged by the one that survived.
  const people = new Map<string, { gone: boolean; mergedInto: string | null }>();
  let wanted = unique([
    ...all((ref) => ref.candidates),
    ...[...applicationRows, ...interviewRows, ...offerRows, ...letterOffers, ...threadRows, ...taskRows, ...outboxRows].map(
      (row) => row.candidateId,
    ),
    ...documentRows.map((row) => (row.targetType === "candidate" ? row.targetId : null)),
    ...addressed.map((row) => row.id),
  ]);
  for (let hop = 0; hop < 4 && wanted.length > 0; hop += 1) {
    const found = await db
      .select({
        id: candidates.id,
        deletedAt: candidates.deletedAt,
        anonymizedAt: candidates.anonymizedAt,
        mergedInto: candidates.mergedIntoId,
      })
      .from(candidates)
      .where(and(eq(candidates.workspaceId, workspaceId), inArray(candidates.id, wanted)));
    for (const row of found) {
      people.set(row.id, {
        gone: Boolean(row.deletedAt || row.anonymizedAt),
        mergedInto: row.mergedInto,
      });
    }
    wanted = unique(found.map((row) => row.mergedInto)).filter((id) => !people.has(id));
  }
  const survivor = (id: string): string | null => {
    let current = id;
    for (let hop = 0; hop < 4; hop += 1) {
      const person = people.get(current);
      if (!person) return null;
      if (!person.mergedInto) return person.gone ? null : current;
      current = person.mergedInto;
    }
    return null;
  };

  const applicationOf = byId(applicationRows);
  const interviewOf = byId(interviewRows);
  const offerOf = byId([...offerRows, ...letterOffers]);
  const threadOf = byId(threadRows);
  const taskOf = byId(taskRows);
  const noteOf = byId(noteRows);
  const outboxOf = byId(outboxRows);

  /** Null: something the notice names is gone. */
  const subjects = refs.map((ref): Subject[] | null => {
    const found: Subject[] = [];
    const person = (candidateId: string | null, jobId: string | null = null) =>
      found.push({ candidateId, jobId });
    for (const id of ref.candidates) person(id);
    for (const id of ref.jobs) person(null, id);
    for (const [ids, map] of [
      [ref.applications, applicationOf],
      [ref.interviews, interviewOf],
      [ref.offers, offerOf],
    ] as const) {
      for (const id of ids) {
        const row = map.get(id);
        if (!row) return null;
        person(row.candidateId, row.jobId);
      }
    }
    for (const id of ref.threads) {
      const row = threadOf.get(id);
      if (!row) return null;
      const application = row.applicationId ? applicationOf.get(row.applicationId) : undefined;
      person(row.candidateId, application?.jobId ?? null);
    }
    for (const id of ref.tasks) {
      const row = taskOf.get(id);
      if (!row) return null;
      const application = row.applicationId ? applicationOf.get(row.applicationId) : undefined;
      person(row.candidateId ?? application?.candidateId ?? null, application?.jobId ?? row.jobId);
    }
    for (const id of ref.documents) {
      const rowsOfDocument = documentRows.filter((row) => row.id === id);
      if (rowsOfDocument.length === 0) return null;
      for (const row of rowsOfDocument) {
        if (row.targetType === "candidate") person(row.targetId);
        const offer = offerDocument(row) && row.targetId ? offerOf.get(row.targetId) : undefined;
        if (offer) person(offer.candidateId, offer.jobId);
        if (row.targetType === "application" && row.targetId) {
          const application = applicationOf.get(row.targetId);
          if (application) person(application.candidateId, application.jobId);
        }
      }
    }
    if (ref.notes.some((id) => !noteOf.has(id))) return null;
    if (ref.recipient) {
      const queued = ref.outboxId ? outboxOf.get(ref.outboxId) : undefined;
      const theirs = addressed.filter((row) => row.email === ref.recipient);
      for (const row of theirs) person(row.id);
      if (queued?.candidateId) person(queued.candidateId);
      // Nothing left to say whose address it was: it may have been erased.
      else if (!queued && theirs.length === 0 && !colleagues.has(ref.recipient)) return null;
    }
    return found;
  });

  const resolved = subjects.flatMap((found) => found ?? []);
  const reader: ActiveMember = { userId: viewer.userId, role: viewer.role, email: "" };
  const candidateIds = unique(
    resolved.map((subject) => (subject.candidateId ? survivor(subject.candidateId) : null)),
  );
  const jobIds = unique(resolved.map((subject) => subject.jobId));
  const visibility = await visibleRecords(
    {
      workspaceId,
      members: [reader],
      candidateIds,
      jobIds,
      applicationJobIds: jobIds,
    },
    db,
  );

  // People on an interview may open it whatever their role's job scope.
  const panel = new Set(
    (
      await many(interviewIds, () =>
        db
          .select({ interviewId: interviewParticipants.interviewId })
          .from(interviewParticipants)
          .where(
            and(
              eq(interviewParticipants.workspaceId, workspaceId),
              eq(interviewParticipants.userId, viewer.userId),
              inArray(interviewParticipants.interviewId, interviewIds),
            ),
          ),
      )
    ).map((row) => row.interviewId),
  );
  const assigned = panel.size
    ? await visibleRecords(
        {
          workspaceId,
          members: [reader],
          candidateIds,
          jobIds,
          applicationJobIds: jobIds,
          assigned: true,
        },
        db,
      )
    : null;

  const about = new Map<string, string[]>();
  const hidden = new Set(
    rows.flatMap((row, index) => {
      const found = subjects[index];
      if (!found) return [row.id];
      const may =
        assigned && refs[index]!.interviews.some((id) => panel.has(id)) ? assigned : visibility;
      // A job named beside a candidate is judged as part of their application.
      const aboutCandidate = found.some((subject) => subject.candidateId);
      const visible = found.every((subject) => {
        if (subject.candidateId) {
          const id = survivor(subject.candidateId);
          if (!id || !may.candidates.has(id)) return false;
        }
        if (!subject.jobId) return true;
        return (aboutCandidate ? may.applicationJobs : may.jobs).has(subject.jobId);
      });
      if (visible) {
        const ids = found.flatMap((subject) => {
          if (!subject.candidateId) return [];
          const kept = survivor(subject.candidateId);
          return kept && kept !== subject.candidateId ? [subject.candidateId, kept] : [subject.candidateId];
        });
        if (ids.length) about.set(row.id, unique(ids));
      }
      return visible ? [] : [row.id];
    }),
  );
  return { hidden, about };
}
