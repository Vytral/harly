import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  applications,
  candidates,
  db,
  documentRequests,
  documents,
  interviews,
  member,
  offers,
  signatureEnvelopes,
  signatureRecipients,
} from "@harly/db";

import en from "../../../messages/en.json";
import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";
import { allowAllActor } from "@/test-support/transition-actor";

const session = vi.hoisted(() => ({ workspaceId: "", candidateId: "", firstName: "Casey", lastName: "Doe", email: "" }));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "portal-token" }) }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/portal-auth", () => ({
  PORTAL_SESSION_COOKIE: "portal",
  resolvePortalSession: async () => ({ ...session }),
}));
vi.mock("@/features/portal/PortalShellServer", () => ({
  PortalShell: ({ children }: { children: ReactNode }) => children,
}));
// Not under test, and an async component the static renderer cannot wait for.
vi.mock("@/features/portal/PortalApplicationRow", () => ({ PortalApplicationRow: () => null, PROGRESS_PILL_TONE: {} }));
vi.mock("@/server/webhooks/emit", () => ({ emitWebhookEvent: vi.fn(async () => undefined) }));
vi.mock("@/server/events/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/events/emit")>()),
  publishPersistedDomainEvents: vi.fn(async () => undefined),
}));

import PortalDashboardPage from "@/app/(portal)/portal/dashboard/page";
import ApplicationDetailPage from "@/app/(portal)/portal/applications/[applicationId]/page";
import { transitionApplications } from "@/features/applications/transitions";
import { closeInterview, createInterview } from "@/features/interviews/lifecycle";

const DAY = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY);

describe.skipIf(!runPipelineIntegration)("candidate portal pages (database)", () => {
  let fx: PipelineFixture;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    session.workspaceId = fx.workspaceId;
    // The recruiter who rejects also cancels the interviews, which takes a member.
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: fx.workspaceId,
      userId: fx.userId,
      role: "admin",
      createdAt: new Date(),
    });
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  const html = (node: ReactNode) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        {node}
      </NextIntlClientProvider>,
    );
  const dashboard = async () => html(await PortalDashboardPage());
  const detail = async (applicationId: string) =>
    html(
      await ApplicationDetailPage({
        params: Promise.resolve({ applicationId }),
        searchParams: Promise.resolve({}),
      }),
    );
  /** The visible text only, so a failure is readable. */
  const textOf = (markup: string) => markup.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
  /** The order these texts appear in, failing when one is missing. */
  const inOrder = (markup: string, ...texts: string[]) => {
    const at = texts.map((text) => markup.indexOf(text));
    expect(at, texts.join(" | ")).not.toContain(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  };

  let candidateId: string;
  /** The candidate's applications, oldest first. */
  let apps: string[];

  async function addApplications(count: number) {
    const [candidate] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "Casey", lastName: "Doe", email: `casey-${randomUUID()}@example.test` })
      .returning({ id: candidates.id, email: candidates.email });
    candidateId = candidate!.id;
    session.candidateId = candidateId;
    session.email = candidate!.email!;
    apps = [];
    for (let i = 0; i < count; i += 1) {
      const { jobId, stages } = i === 0 ? { jobId: fx.jobId, stages: fx.stages } : await fx.addJob();
      const [application] = await db
        .insert(applications)
        .values({
          workspaceId: fx.workspaceId,
          candidateId,
          jobId,
          currentStageId: stages.applied!.id,
          status: "active",
          appliedAt: inDays(-30 + i),
        })
        .returning({ id: applications.id });
      apps.push(application!.id);
    }
  }
  const jobOf = async (applicationId: string) =>
    (await db.select({ jobId: applications.jobId }).from(applications).where(eq(applications.id, applicationId)))[0]!.jobId;

  async function addInterview(applicationId: string, values: Partial<typeof interviews.$inferInsert> = {}) {
    const [row] = await db
      .insert(interviews)
      .values({
        workspaceId: fx.workspaceId,
        applicationId,
        candidateId,
        jobId: await jobOf(applicationId),
        title: "Panel interview",
        scheduledAt: inDays(5),
        ...values,
      })
      .returning({ id: interviews.id });
    return row!.id;
  }
  async function addOffer(applicationId: string, expiresAt: Date | null) {
    await db.insert(offers).values({
      workspaceId: fx.workspaceId,
      applicationId,
      candidateId,
      jobId: await jobOf(applicationId),
      status: "sent",
      title: "Staff Engineer",
      esignSubmissionId: "native:letter",
      expiresAt,
      createdById: fx.userId,
    });
  }

  /** An accepted document, sent for signature afterwards. `signedBy` lists who signs, in order. */
  async function addDocumentToSign(applicationId: string, signedBy: Array<{ email: string; status: string }>) {
    const [envelope] = await db
      .insert(signatureEnvelopes)
      .values({ workspaceId: fx.workspaceId, provider: "native", providerEnvelopeId: `native:${randomUUID()}`, kind: "document", status: "sent" })
      .returning({ id: signatureEnvelopes.id });
    await db.insert(signatureRecipients).values(
      signedBy.map((signer, index) => ({
        workspaceId: fx.workspaceId,
        envelopeId: envelope!.id,
        providerRecipientId: `native-token:${randomUUID()}`,
        email: signer.email,
        name: "Signer",
        routingOrder: index + 1,
        status: signer.status,
        linkExpiresAt: inDays(10),
      })),
    );
    const [document] = await db
      .insert(documents)
      .values({
        workspaceId: fx.workspaceId,
        name: "Agreement",
        originalName: "agreement.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1,
        checksum: "0".repeat(64),
        storageKey: `tests/${randomUUID()}.pdf`,
        signatureStatus: "pending",
        signatureProvider: "native",
        signatureEnvelopeRefId: envelope!.id,
      })
      .returning({ id: documents.id });
    await db.insert(documentRequests).values({
      workspaceId: fx.workspaceId,
      applicationId,
      candidateId,
      title: "Signed agreement",
      status: "accepted",
      documentId: document!.id,
    });
  }

  describe("what the dashboard asks of the candidate", () => {
    beforeEach(() => addApplications(8));

    it("finds an offer and an interview on the oldest of many applications", async () => {
      await addInterview(apps[0]!);
      expect(textOf(await dashboard())).toContain("Panel interview");
      await addOffer(apps[1]!, null);
      const markup = await dashboard();
      expect(textOf(markup)).toContain("Review and sign: Staff Engineer");
      expect(textOf(markup)).not.toContain("Nothing to do right now");
    });

    it("puts the nearest deadline first, whatever the kind of task", async () => {
      await addOffer(apps[0]!, inDays(9));
      await addInterview(apps[1]!, { scheduledAt: inDays(2) });
      await db.insert(documentRequests).values({
        workspaceId: fx.workspaceId,
        applicationId: apps[2]!,
        candidateId,
        title: "Proof of address",
        status: "pending",
        dueAt: inDays(1),
      });
      inOrder(await dashboard(), "1 document requested", "Panel interview", "Review and sign: Staff Engineer");
    });

    it("asks for the signature of a document that was already accepted", async () => {
      await addDocumentToSign(apps[0]!, [{ email: session.email, status: "sent" }]);
      expect(textOf(await dashboard())).toContain("1 document to sign");
      expect(textOf(await detail(apps[0]!))).toContain("Review &amp; sign");
    });

    it("asks nothing once the candidate signed and a colleague of the recruiter is next", async () => {
      await addDocumentToSign(apps[0]!, [
        { email: session.email, status: "signed" },
        { email: "countersigner@example.test", status: "sent" },
      ]);
      expect(textOf(await dashboard())).toContain("Nothing to do right now");
      expect(textOf(await detail(apps[0]!))).not.toContain("Review &amp; sign");
    });
  });

  describe("interviews on the application page", () => {
    const ctx = () => ({ workspaceId: fx.workspaceId, actorUserId: null, via: "system" as const });
    const book = (applicationId: string, title: string, scheduledAt: Date) =>
      createInterview(
        ctx(),
        { applicationId, candidateId, title, type: "screening", mode: "phone", scheduledAt, durationMins: 30, notes: "Internal: weak on SQL" },
        { notifyCandidate: false },
      ).then(({ interview }) => interview.id);
    const eventDate = (interviewId: string, type: string, createdAt: Date) =>
      db
        .update(activityEvents)
        .set({ createdAt })
        .where(and(eq(activityEvents.type, type), sql`${activityEvents.metadata}->>'interviewId' = ${interviewId}`));

    beforeEach(() => addApplications(1));

    it("keeps a cancelled interview as history, without internal notes", async () => {
      const id = await book(apps[0]!, "Hiring manager call", inDays(4));
      await closeInterview(ctx(), id, "canceled", { notifyCandidate: false });
      const markup = await detail(apps[0]!);
      expect(textOf(markup)).toContain("Hiring manager call");
      expect(textOf(markup)).toContain("Canceled");
      expect(textOf(markup)).toContain("Hiring manager call canceled");
      expect(textOf(markup)).not.toContain("Internal: weak on SQL");
      expect(textOf(await dashboard())).toContain("Nothing to do right now");
    });

    it("dates an interview in the timeline by when it was booked, not when it is due", async () => {
      const first = await book(apps[0]!, "Phone screen", inDays(1));
      const second = await book(apps[0]!, "Panel", inDays(6));
      await eventDate(first, "interview.scheduled", inDays(-6));
      await eventDate(second, "interview.scheduled", inDays(-5));
      await db.update(interviews).set({ status: "completed", scheduledAt: inDays(-2) }).where(eq(interviews.id, first));
      // Newest first: the panel was booked before the phone screen took place.
      inOrder(await detail(apps[0]!), "Phone screen completed", "Panel scheduled", "Phone screen scheduled", "Application submitted");
    });

    const reject = (emailDelayHours: 0 | 24) =>
      transitionApplications({
        workspaceId: fx.workspaceId,
        actor: allowAllActor(fx.userId),
        applicationIds: [apps[0]!],
        transition: { kind: "reject", rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours } },
      });

    it("does not give away a held rejection through the interview it cancelled", async () => {
      const earlier = await book(apps[0]!, "Phone screen", inDays(1));
      await closeInterview(ctx(), earlier, "canceled", { notifyCandidate: false });
      await db
        .update(activityEvents)
        .set({ createdAt: new Date(Date.now() - 60 * 60_000) })
        .where(and(eq(activityEvents.entityId, apps[0]!), eq(activityEvents.type, "interview.canceled")));
      const id = await book(apps[0]!, "Final round", inDays(4));
      await reject(24);
      const [row] = await db.select().from(interviews).where(eq(interviews.id, id));
      expect(row!.status).toBe("canceled");

      const markup = await detail(apps[0]!);
      expect(textOf(markup)).not.toContain("Final round");
      expect(textOf(markup)).not.toContain("not selected");
      // What was cancelled before the decision has nothing to hide.
      expect(textOf(markup)).toContain("Phone screen canceled");
    });

    it("shows that cancellation once the candidate has been told", async () => {
      await book(apps[0]!, "Final round", inDays(4));
      await reject(0);
      const markup = await detail(apps[0]!);
      expect(textOf(markup)).toContain("Final round canceled");
      expect(textOf(markup)).toContain("Application not selected");
    });
  });
});
