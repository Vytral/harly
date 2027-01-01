import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, isNull } from "drizzle-orm";

import {
  applications,
  candidates,
  consentRecords,
  createDatabaseClient,
  documents,
  interviews,
  jobs,
  jobStages,
  offers,
  scorecards,
  signatureEnvelopes,
  signatureRecipients,
} from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE, STAGE_KINDS, STAGE_NAMES } from "./constants";

export async function readHiringState(jobId: string, email: string = FIXTURE.candidateEmail) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);

  try {
    const [candidate] = await db
      .select({
        id: candidates.id,
        firstName: candidates.firstName,
        lastName: candidates.lastName,
        email: candidates.email,
      })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, FIXTURE.workspaceId),
          eq(candidates.email, email),
          isNull(candidates.deletedAt),
        ),
      )
      .limit(1);

    if (!candidate) {
      return { candidate: null, application: null, interview: null, scorecard: null, offer: null, envelope: null, document: null, consent: null };
    }

    const [application] = await db
      .select({
        id: applications.id,
        status: applications.status,
        currentStageId: applications.currentStageId,
      })
      .from(applications)
      .where(
        and(
          eq(applications.workspaceId, FIXTURE.workspaceId),
          eq(applications.candidateId, candidate.id),
          eq(applications.jobId, jobId),
        ),
      )
      .orderBy(desc(applications.appliedAt))
      .limit(1);

    if (!application) {
      return { candidate, application: null, interview: null, scorecard: null, offer: null, envelope: null, document: null, consent: null };
    }

    const [[interview], [scorecard], [offer], [consent]] = await Promise.all([
      db
        .select({
          id: interviews.id,
          status: interviews.status,
          scheduledAt: interviews.scheduledAt,
          mode: interviews.mode,
        })
        .from(interviews)
        .where(eq(interviews.applicationId, application.id))
        .orderBy(desc(interviews.createdAt))
        .limit(1),
      db
        .select({
          id: scorecards.id,
          rating: scorecards.rating,
          comment: scorecards.comment,
          stageName: scorecards.stageName,
        })
        .from(scorecards)
        .where(eq(scorecards.applicationId, application.id))
        .orderBy(desc(scorecards.createdAt))
        .limit(1),
      db
        .select({
          id: offers.id,
          status: offers.status,
          title: offers.title,
          esignSubmissionId: offers.esignSubmissionId,
          signatureEnvelopeRefId: offers.signatureEnvelopeRefId,
        })
        .from(offers)
        .where(eq(offers.applicationId, application.id))
        .orderBy(desc(offers.createdAt))
        .limit(1),
      db
        .select({
          id: consentRecords.id,
          granted: consentRecords.granted,
          consentType: consentRecords.consentType,
        })
        .from(consentRecords)
        .where(eq(consentRecords.applicationId, application.id))
        .orderBy(desc(consentRecords.createdAt))
        .limit(1),
    ]);

    const envelope = offer?.signatureEnvelopeRefId
      ? (
          await db
            .select({
              id: signatureEnvelopes.id,
              provider: signatureEnvelopes.provider,
              status: signatureEnvelopes.status,
              completedAt: signatureEnvelopes.completedAt,
            })
            .from(signatureEnvelopes)
            .where(eq(signatureEnvelopes.id, offer.signatureEnvelopeRefId))
            .limit(1)
        )[0]
      : null;

    const document = envelope
      ? (
          await db
            .select({
              id: documents.id,
              signatureStatus: documents.signatureStatus,
              signatureProvider: documents.signatureProvider,
            })
            .from(documents)
            .where(eq(documents.signatureEnvelopeRefId, envelope.id))
            .limit(1)
        )[0]
      : null;

    return { candidate, application, interview: interview ?? null, scorecard: scorecard ?? null, offer: offer ?? null, envelope: envelope ?? null, document: document ?? null, consent: consent ?? null };
  } finally {
    await sql.end({ timeout: 1 });
  }
}

export async function readNativeSigningState(documentName: string) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    const [document] = await db
      .select({
        id: documents.id,
        name: documents.name,
        signatureStatus: documents.signatureStatus,
        signatureEnvelopeRefId: documents.signatureEnvelopeRefId,
        fieldsSnapshot: documents.fieldsSnapshot,
      })
      .from(documents)
      .where(
        and(
          eq(documents.workspaceId, FIXTURE.workspaceId),
          eq(documents.name, documentName),
        ),
      )
      .orderBy(desc(documents.createdAt))
      .limit(1);

    if (!document) return { document: null, envelope: null, recipients: [] };
    const [envelope] = document.signatureEnvelopeRefId
      ? await db
          .select({
            id: signatureEnvelopes.id,
            status: signatureEnvelopes.status,
            completedAt: signatureEnvelopes.completedAt,
          })
          .from(signatureEnvelopes)
          .where(eq(signatureEnvelopes.id, document.signatureEnvelopeRefId))
          .limit(1)
      : [];
    const recipients = envelope
      ? await db
          .select({
            id: signatureRecipients.id,
            name: signatureRecipients.name,
            email: signatureRecipients.email,
            routingOrder: signatureRecipients.routingOrder,
            status: signatureRecipients.status,
          })
          .from(signatureRecipients)
          .where(eq(signatureRecipients.envelopeId, envelope.id))
          .orderBy(asc(signatureRecipients.routingOrder))
      : [];
    return { document, envelope: envelope ?? null, recipients };
  } finally {
    await sql.end({ timeout: 1 });
  }
}

/** Changes which application sections the fixture job asks for; returns the previous configuration. */
export async function setFixtureApplicationConfig(
  change: (current: Record<string, unknown>) => Record<string, unknown>,
) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    const [job] = await db
      .select({ applicationConfig: jobs.applicationConfig })
      .from(jobs)
      .where(eq(jobs.id, FIXTURE.jobId))
      .limit(1);
    if (!job) throw new Error("The E2E fixture job is missing.");
    const previous = job.applicationConfig as Record<string, unknown>;
    await db
      .update(jobs)
      .set({ applicationConfig: change(structuredClone(previous)) as typeof jobs.$inferInsert.applicationConfig })
      .where(eq(jobs.id, FIXTURE.jobId));
    return previous;
  } finally {
    await sql.end();
  }
}

/**
 * A copy of the fixture job with its own stages, for a spec that hires: filling
 * the only opening closes the job, and the shared one has to stay open for the
 * others (the public apply endpoints, the portal and invitations need it).
 */
export async function createOwnJob(prefix: string) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  const jobId = randomUUID();
  const jobSlug = `${prefix}-${jobId.slice(0, 8)}`;
  const stageIds = STAGE_NAMES.map(() => randomUUID());
  try {
    const [shared] = await db.select().from(jobs).where(eq(jobs.id, FIXTURE.jobId));
    await db.insert(jobs).values({ ...shared!, id: jobId, slug: jobSlug });
    await db.insert(jobStages).values(
      stageIds.map((id, order) => ({
        id,
        workspaceId: FIXTURE.workspaceId,
        jobId,
        name: STAGE_NAMES[order]!,
        kind: STAGE_KINDS[order]!,
        order,
        color: "#c8f560",
      })),
    );
    return { jobId, jobSlug, stageIds };
  } finally {
    await sql.end({ timeout: 1 });
  }
}

/** Filling the opening already closes it; this covers a run that failed earlier. */
export async function closeJob(jobId: string) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    await db.update(jobs).set({ status: "closed" }).where(eq(jobs.id, jobId));
  } finally {
    await sql.end({ timeout: 1 });
  }
}

/** Makes the fixture job accept applications, whatever earlier specs left. */
export async function openFixtureJob() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    const [previous] = await db
      .select({ status: jobs.status, publishedAt: jobs.publishedAt, validThrough: jobs.validThrough, deletedAt: jobs.deletedAt })
      .from(jobs)
      .where(eq(jobs.id, FIXTURE.jobId))
      .limit(1);
    if (!previous) throw new Error("The E2E fixture job is missing.");
    await db
      .update(jobs)
      .set({ status: "open", publishedAt: null, validThrough: null, deletedAt: null })
      .where(eq(jobs.id, FIXTURE.jobId));
    return async () => {
      const again = createDatabaseClient(E2E_DATABASE_URL);
      try {
        await again.db.update(jobs).set(previous).where(eq(jobs.id, FIXTURE.jobId));
      } finally {
        await again.sql.end();
      }
    };
  } finally {
    await sql.end();
  }
}
