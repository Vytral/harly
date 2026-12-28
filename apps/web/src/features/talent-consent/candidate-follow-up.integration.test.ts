import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Talent consent and the survey on a real database. The mail provider and the
// portal session are the only fakes.

const state = vi.hoisted(() => ({
  session: null as null | { workspaceId: string; candidateId: string },
  mail: [] as Array<{ to: string; subject: string; text: string }>,
  pending: [] as Array<Promise<unknown>>,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: (run: unknown) => run }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "session" }) }),
  headers: async () => new Headers({ "x-forwarded-for": "198.51.100.7" }),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (work: () => Promise<unknown>) => void state.pending.push(Promise.resolve().then(work)),
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/i18n/server", async () => {
  const { translatorFor } = await import("@/i18n/translator");
  return { getLocale: async () => "en", getTranslations: async (namespace: string) => translatorFor("en", namespace as never) };
});
vi.mock("@/lib/portal-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/portal-auth")>()),
  resolvePortalSession: async () => state.session,
}));
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async (options: { to: string; subject: string; react: never }) => {
    const { renderEmailText } = await import("@harly/emails");
    const text = await renderEmailText(options.react);
    state.mail.push({ to: options.to, subject: options.subject, text });
    return { messageId: `<${randomUUID()}@example.test>`, from: "jobs@example.test", text };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    getWorkspaceEmailSender: async () => ({ from: "jobs@example.test", send }),
    sendWorkspaceEmail: async (_workspaceId: string, options: Parameters<typeof send>[0]) => send(options),
  };
});

import * as t from "@harly/db";
import { db } from "@harly/db";

import { transitionApplications } from "@/features/applications/transitions";
import { redeemCandidateLink } from "@/features/candidate-links/redeem";
import { anonymizeCandidateForRetention, findDueCandidatesForRetention } from "@/features/candidates/retention";
import { surveySummary } from "@/features/survey/report";
import { sendDueSurveys } from "@/features/survey/service";
import { processEmailOutbox } from "@/lib/email/outbox-processor";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

import { giveTalentConsentAction, withdrawTalentConsentAction } from "./portal-actions";
import { remindExpiringConsents } from "./reminders";
import { consentOffer, grantConsent, liveConsent } from "./service";

const DAY = 86_400_000;
const LONG_AGO = new Date(Date.now() - 800 * DAY);

describe.skipIf(!runPipelineIntegration)("talent consent and the candidate survey", { timeout: 120_000 }, () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    await db.insert(t.workspaceSettings).values({
      organizationId: fx.workspaceId,
      dataRetentionEnabled: true,
      dataRetentionApplicantsMonths: 12,
    });
  });
  beforeEach(async () => {
    state.mail = [];
    await settings({ talentConsentMonths: 12, candidateSurveyEnabled: true });
  });
  afterAll(async () => {
    await Promise.allSettled(state.pending);
    await fx?.cleanup();
  });

  const settings = (values: Partial<typeof t.workspaceSettings.$inferInsert>) =>
    db.update(t.workspaceSettings).set(values).where(eq(t.workspaceSettings.organizationId, fx.workspaceId));

  async function addCandidate() {
    const [row] = await db
      .insert(t.candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Synthetic", lastName: "Person", email: `${randomUUID()}@example.test`, updatedAt: LONG_AGO })
      .returning();
    state.session = { workspaceId: fx.workspaceId, candidateId: row!.id };
    return row!;
  }

  const give = async () => giveTalentConsentAction((await consentOffer(fx.workspaceId))!.textHash);
  const consents = (candidateId: string) =>
    db.select().from(t.talentConsents).where(eq(t.talentConsents.candidateId, candidateId)).orderBy(t.talentConsents.grantedAt);
  const isDue = async (id: string) => (await findDueCandidatesForRetention(1000)).some((row) => row.id === id);
  const deliver = () => processEmailOutbox({ workspaceId: fx.workspaceId });
  const linksTo = (address: string) =>
    state.mail.filter((mail) => mail.to === address).flatMap((mail) => [...mail.text.matchAll(/\/c\/([A-Za-z0-9_-]{43})/g)].map((m) => m[1]!));
  const form = (values: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(values)) data.set(key, value);
    return data;
  };
  const expire = (candidateId: string, inDays: number) =>
    db
      .update(t.talentConsents)
      .set({ grantedAt: new Date(Date.now() - 300 * DAY), expiresAt: new Date(Date.now() + inDays * DAY) })
      .where(eq(t.talentConsents.candidateId, candidateId));

  describe("consent", () => {
    it("is not asked until a duration is set", async () => {
      await settings({ talentConsentMonths: null });
      expect(await consentOffer(fx.workspaceId)).toBeNull();
      await addCandidate();
      expect(await giveTalentConsentAction("anything")).toMatchObject({ ok: false });
    });

    it("records the words agreed to, renews as a new grant and withdraws", async () => {
      const person = await addCandidate();
      const offer = (await consentOffer(fx.workspaceId))!;
      expect(await giveTalentConsentAction("another text")).toMatchObject({ ok: false });
      expect(await give()).toEqual({ ok: true });
      const [first] = await consents(person.id);
      expect(first).toMatchObject({ textVersion: "1", textHash: offer.textHash, locale: "en", source: "portal", purpose: "talent_pool" });
      const [proof] = await db.select().from(t.consentRecords).where(eq(t.consentRecords.id, first!.consentRecordId!));
      expect(proof).toMatchObject({ consentText: offer.text, consentType: "talent_pool", granted: true });

      expect(await give()).toEqual({ ok: true });
      const [replaced, current] = await consents(person.id);
      expect(replaced!.supersededAt).not.toBeNull();
      // A year from today, not two years from the first grant.
      expect(current!.expiresAt.getTime()).toBeLessThan(Date.now() + 367 * DAY);

      expect(await withdrawTalentConsentAction()).toEqual({ ok: true });
      expect(await liveConsent(fx.workspaceId, person.id)).toBeNull();
      const events = await db
        .select()
        .from(t.domainEventOutbox)
        .where(and(eq(t.domainEventOutbox.aggregateId, person.id), eq(t.domainEventOutbox.eventName, "candidate.talent_consent_changed")));
      expect(events.length).toBeGreaterThanOrEqual(3);
    });

    it("moves the automatic retention date and nothing else", async () => {
      const person = await addCandidate();
      expect(await isDue(person.id)).toBe(true);
      await give();
      await db.update(t.candidates).set({ updatedAt: LONG_AGO }).where(eq(t.candidates.id, person.id));
      expect(await isDue(person.id)).toBe(false);
      expect(await anonymizeCandidateForRetention(person.id, fx.workspaceId, 12)).toBe("skipped_talent_consent");
      await expire(person.id, -1);
      expect(await isDue(person.id)).toBe(true);
      await expire(person.id, 100);
      await withdrawTalentConsentAction();
      await db.update(t.candidates).set({ updatedAt: LONG_AGO }).where(eq(t.candidates.id, person.id));
      expect(await isDue(person.id)).toBe(true);
    });

    it("is either seen by a running anonymization or refused", async () => {
      for (let round = 0; round < 6; round += 1) {
        const person = await addCandidate();
        const offer = (await consentOffer(fx.workspaceId))!;
        const [outcome, granted] = await Promise.all([
          anonymizeCandidateForRetention(person.id, fx.workspaceId, 12),
          db.transaction((tx) =>
            grantConsent(tx, { workspaceId: fx.workspaceId, candidateId: person.id, offer, locale: "en", source: "portal" }),
          ),
        ]);
        expect([outcome, granted === null]).toEqual(outcome === "anonymized" ? ["anonymized", true] : ["skipped_talent_consent", false]);
      }
    });

    it("reminds once, however many runs, and lets silence lapse", async () => {
      const person = await addCandidate();
      await give();
      await expire(person.id, 10);
      await Promise.all(state.pending);
      state.mail = [];
      await Promise.all([remindExpiringConsents(), remindExpiringConsents()]);
      await deliver();
      expect(state.mail.filter((mail) => mail.to === person.email)).toHaveLength(1);
      await remindExpiringConsents();
      await deliver();
      expect(state.mail.filter((mail) => mail.to === person.email)).toHaveLength(1);
      await expire(person.id, -1);
      expect(await liveConsent(fx.workspaceId, person.id)).toBeNull();
      expect(await consents(person.id)).toHaveLength(1);
    });

    it("is renewed and withdrawn from the email, each link once", async () => {
      const person = await addCandidate();
      await give();
      await expire(person.id, 10);
      await Promise.all(state.pending);
      state.mail = [];
      await remindExpiringConsents();
      await deliver();
      const [renew, withdraw] = linksTo(person.email);
      const textHash = (await consentOffer(fx.workspaceId))!.textHash;

      expect(await redeemCandidateLink(renew!, form({ textHash: "other" }))).toBeNull();
      expect(await redeemCandidateLink(renew!, form({ textHash }))).toMatchObject({ redirectTo: "/c/done?thanks=renewed" });
      expect(await redeemCandidateLink(renew!, form({ textHash }))).toBeNull();
      expect((await consents(person.id)).at(-1)).toMatchObject({ source: "email_link" });
      // Using one ends the other; the confirmation brings a fresh way out.
      expect(await redeemCandidateLink(withdraw!)).toBeNull();
      state.mail = [];
      await deliver();
      const [fresh] = linksTo(person.email);
      expect(await redeemCandidateLink(fresh!)).toMatchObject({ redirectTo: "/c/done?thanks=withdrawn" });
      expect(await liveConsent(fx.workspaceId, person.id)).toBeNull();
    });
  });

  describe("survey", () => {
    const invites = (applicationId: string) =>
      db.select().from(t.candidateSurveyInvites).where(eq(t.candidateSurveyInvites.applicationId, applicationId));
    const due = (applicationId: string) =>
      db.update(t.candidateSurveyInvites).set({ sendAfter: new Date(Date.now() - 1000) }).where(eq(t.candidateSurveyInvites.applicationId, applicationId));
    async function reject(applicationId: string, emailDelayHours?: number) {
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [applicationId],
        transition: {
          kind: "reject",
          rejection: { reasonCode: "other", sendEmail: emailDelayHours !== undefined, emailDelayHours },
        },
        emails: "queue",
      });
    }
    const application = async () => {
      const made = await fx.addApplication({ stageId: fx.stages.applied!.id });
      const [row] = await db.select({ email: t.candidates.email }).from(t.candidates).where(eq(t.candidates.id, made.candidateId));
      return { ...made, email: row!.email };
    };
    const surveys = (address: string) => state.mail.filter((mail) => mail.to === address && mail.subject.includes("How did your application"));

    it("invites nobody while it is off", async () => {
      await settings({ candidateSurveyEnabled: null });
      const made = await application();
      await reject(made.applicationId);
      expect(await invites(made.applicationId)).toEqual([]);
    });

    it("asks about a held rejection only once it can be seen, and once", async () => {
      const made = await application();
      await reject(made.applicationId, 24);
      await due(made.applicationId);
      expect(await sendDueSurveys()).toBe(0);
      expect((await invites(made.applicationId))[0]).toMatchObject({ sentAt: null });
      await deliver();
      expect(surveys(made.email)).toEqual([]);

      // The notice is out.
      await db.execute(
        sql`update "email_outbox" set "status" = 'sent', "sent_at" = now()
          where "workspace_id" = ${fx.workspaceId} and "kind" = 'pipeline.rejected'`,
      );
      await due(made.applicationId);
      await Promise.all([sendDueSurveys(), sendDueSurveys()]);
      await deliver();
      expect(surveys(made.email)).toHaveLength(1);
    });

    it("takes the invitation back when the outcome is undone, and on anonymization", async () => {
      const made = await application();
      await reject(made.applicationId);
      await transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [made.applicationId],
        transition: { kind: "reactivate" },
      });
      expect(await invites(made.applicationId)).toEqual([]);
      await reject(made.applicationId);
      expect(await invites(made.applicationId)).toHaveLength(1);
      await db.update(t.candidates).set({ updatedAt: LONG_AGO }).where(eq(t.candidates.id, made.candidateId));
      expect(await anonymizeCandidateForRetention(made.candidateId, fx.workspaceId, 12)).toBe("anonymized");
      expect(await invites(made.applicationId)).toEqual([]);
    });

    it("stores an answer that names nobody, once", async () => {
      const made = await application();
      await reject(made.applicationId);
      await due(made.applicationId);
      await sendDueSurveys();
      await deliver();
      const [link] = linksTo(made.email);
      expect(await redeemCandidateLink(link!, form({ rating: "9" }))).toBeNull();
      expect(await redeemCandidateLink(link!, form({ rating: "4", clarity: "partly", comment: " Fine. " }))).toMatchObject({
        redirectTo: "/c/done?thanks=answered",
      });
      expect(await redeemCandidateLink(link!, form({ rating: "4" }))).toBeNull();
      const rows = await db.select().from(t.candidateSurveyResponses).where(eq(t.candidateSurveyResponses.workspaceId, fx.workspaceId));
      expect(rows).toMatchObject([{ rating: 4, clarity: "partly", comment: "Fine.", outcome: "rejected", jobId: fx.jobId }]);
      expect(rows[0]!.month.endsWith("-01")).toBe(true);
      expect(JSON.stringify(rows)).not.toContain(made.applicationId);
      expect(JSON.stringify(rows)).not.toContain(made.candidateId);
      await db.delete(t.candidateSurveyResponses).where(eq(t.candidateSurveyResponses.workspaceId, fx.workspaceId));
    });

    it("never shows figures that one answer could be read from", async () => {
      const second = (await fx.addJob()).jobId;
      const third = (await fx.addJob()).jobId;
      const month = (back: number) => {
        const date = new Date();
        date.setUTCDate(1);
        date.setUTCMonth(date.getUTCMonth() - back);
        return date.toISOString().slice(0, 10);
      };
      let n = 0;
      const add = (jobId: string, back: number, count: number) =>
        db.insert(t.candidateSurveyResponses).values(
          Array.from({ length: count }, () => ({
            workspaceId: fx.workspaceId,
            jobId,
            outcome: "hired" as const,
            rating: 1 + (n % 5),
            comment: `answer-${(n += 1)}`,
            month: month(back),
          })),
        );
      await add(fx.jobId, 3, 6);
      await add(second, 3, 3);
      await add(third, 3, 1);
      await add(fx.jobId, 2, 2);
      await add(second, 2, 1);
      await add(third, 2, 4);
      await add(fx.jobId, 1, 5);
      await add(second, 1, 2);
      // The month still running never shows.
      await add(fx.jobId, 0, 20);

      const all = await surveySummary(fx.workspaceId);
      // 6 and 5 from the first job; months 2 and 3 pool the rest only if it reaches five.
      expect(all.total!.responses).toBe(6 + 5 + 7);
      expect(all.comments).toHaveLength(all.total!.responses);
      // Everything one view holds beyond a narrower one, for every filter there is.
      const count = async (jobId?: string, from?: string) => {
        const view = await surveySummary(fx.workspaceId, { jobId, from });
        if (jobId || from) expect(view.comments).toEqual([]);
        for (const row of [...view.byJob, ...view.byMonth]) expect(row.responses).toBeGreaterThanOrEqual(5);
        return view.total?.responses ?? 0;
      };
      const apart = (wider: number, narrower: number) => {
        const difference = wider - narrower;
        expect(difference === 0 || difference >= 5, `${wider} against ${narrower}`).toBe(true);
      };
      const months = [undefined, ...[3, 2, 1, 0].map((back) => month(back).slice(0, 7))];
      for (const jobId of [undefined, fx.jobId, second, third]) {
        const views = [];
        for (const from of months) views.push(await count(jobId, from));
        for (let i = 0; i + 1 < views.length; i += 1) apart(views[i]!, views[i + 1]!);
        if (jobId) for (const [index, from] of months.entries()) apart(await count(undefined, from), views[index]!);
      }
      // What no job accounts for is itself at least five.
      apart(all.total!.responses, all.byJob.reduce((sum, row) => sum + row.responses, 0));
    });
  });
});
