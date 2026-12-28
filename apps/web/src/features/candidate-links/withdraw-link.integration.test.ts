/** "Withdraw this application" from the confirmation email (database). */
import { randomUUID } from "node:crypto";

import { and, eq, like } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  applications,
  candidateLinks,
  candidates,
  db,
  offers,
  rateLimitBuckets,
  workspaceSettings,
} from "@harly/db";
import { renderEmailText } from "@harly/emails";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const state = vi.hoisted(() => ({
  mail: [] as Array<{ to: string; react: never }>,
  pending: [] as Promise<unknown>[],
  session: undefined as string | undefined,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (state.session ? { value: state.session } : undefined), set: () => undefined, delete: () => undefined }),
  headers: async () => new Headers(),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (work: () => Promise<unknown>) => void state.pending.push(Promise.resolve().then(work)),
}));
// What the signature provider does while a sent offer is being closed.
const provider = vi.hoisted(() => ({ silent: false, refusesToRevoke: false }));
vi.mock("@/lib/esign/offer-signature-state", () => ({
  readOfferSignatureState: async () => (provider.silent ? "unknown" : "none"),
}));
vi.mock("@/features/applications/transitions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/applications/transitions")>();
  const { OfferSigningRevocationError } = await import("@/features/offers/close-for-application");
  return {
    ...actual,
    applyTransitionInTx: async (...args: Parameters<typeof actual.applyTransitionInTx>) => {
      const applied = await actual.applyTransitionInTx(...args);
      // Thrown once everything is written: the transaction has to take it back.
      if (provider.refusesToRevoke) throw new OfferSigningRevocationError("synthetic");
      return applied;
    },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", async () => (await import("@/test-support/intl-server-mock")).intlServerMock);
vi.mock("@/lib/email", async (importOriginal) => {
  const send = async (options: { to: string; react: never }) => {
    state.mail.push(options);
    const { renderEmailText } = await import("@harly/emails");
    return { messageId: `<${randomUUID()}@example.test>`, from: "jobs@example.test", text: await renderEmailText(options.react) };
  };
  return {
    ...(await importOriginal<typeof import("@/lib/email")>()),
    sendWorkspaceEmail: (_workspaceId: string, options: never) => send(options),
    getWorkspaceEmailSender: async () => ({ send }),
  };
});

describe.skipIf(!runPipelineIntegration)("withdraw link (database)", { timeout: 60_000 }, () => {
  const fixtures: PipelineFixture[] = [];
  let fixture: PipelineFixture;
  let workspaceId: string;

  beforeEach(async () => {
    process.env.BETTER_AUTH_SECRET ??= "test-only-secret";
    state.mail.length = 0;
    state.session = undefined;
    provider.silent = false;
    provider.refusesToRevoke = false;
    await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "portal:link%"));
    fixture = await createPipelineFixture();
    fixtures.push(fixture);
    workspaceId = fixture.workspaceId;
    await settings({ candidateWithdrawEnabled: true, candidatePortalEnabled: false });
  });
  afterAll(async () => {
    for (const each of fixtures) await each.cleanup();
  });

  const settings = (values: Partial<typeof workspaceSettings.$inferInsert>) =>
    db
      .insert(workspaceSettings)
      .values({ organizationId: workspaceId, ...values })
      .onConflictDoUpdate({ target: workspaceSettings.organizationId, set: values });

  async function applicant(status: "active" | "rejected" = "active") {
    const made = await fixture.addApplication({ stageId: fixture.stages.applied!.id, status });
    const [{ email }] = await db.select({ email: candidates.email }).from(candidates).where(eq(candidates.id, made.candidateId));
    return { ...made, email };
  }
  type Applicant = Awaited<ReturnType<typeof applicant>>;

  /** Delivers the confirmation and returns the withdraw token in it. */
  async function confirmation(who: Applicant) {
    const { enqueueEmailOutbox, processEmailOutbox } = await import("@/lib/email/outbox-processor");
    const id = await enqueueEmailOutbox(
      workspaceId,
      "application.received.candidate",
      { candidateEmail: who.email, applicationId: who.applicationId, jobTitle: "Engineer", workspaceName: "Northwind" },
      `confirmation-${who.applicationId}-${randomUUID()}`,
    );
    await processEmailOutbox({ workspaceId, ids: [id!] });
    const text = await renderEmailText(state.mail.at(-1)!.react);
    return { text, token: /\/c\/([\w-]{43})/.exec(text)?.[1] ?? null };
  }

  async function page(token: string, query: { retry?: string } = {}) {
    const Page = (await import("@/app/(public)/c/[token]/page")).default;
    const tree = await Page({ params: Promise.resolve({ token }), searchParams: Promise.resolve(query) });
    const { toData } = await import("@/test-support/secrecy/compare");
    return JSON.stringify(await toData(tree)).replaceAll(token, "<token>");
  }

  async function post(token: string) {
    const { POST } = await import("@/app/api/portal/auth/link/route");
    const body = new FormData();
    body.set("token", token);
    const response = await POST(
      new NextRequest("https://ci.example.invalid/api/portal/auth/link", {
        method: "POST",
        body,
        headers: { origin: "https://ci.example.invalid", "sec-fetch-site": "same-origin" },
      }),
    );
    while (state.pending.length > 0) await state.pending.shift();
    return response;
  }

  const statusOf = async (id: string) =>
    (await db.select({ status: applications.status }).from(applications).where(eq(applications.id, id)))[0]!.status;
  const withdrawals = (applicationId: string) =>
    db
      .select()
      .from(activityEvents)
      .where(and(eq(activityEvents.entityId, applicationId), eq(activityEvents.type, "application.withdrawn")));
  const linkOf = async (applicationId: string) =>
    (await db.select().from(candidateLinks).where(eq(candidateLinks.applicationId, applicationId)))[0]!;

  it("is offered only where the workspace turned withdrawal on", async () => {
    await settings({ candidateWithdrawEnabled: null });
    const who = await applicant();
    const { text, token } = await confirmation(who);
    expect(token).toBeNull();
    expect(text).not.toContain("Withdraw this application");
  });

  it("shows on opening and acts on the button, once, without the portal", async () => {
    const who = await applicant();
    const { text, token } = await confirmation(who);
    expect(text).toContain("Withdraw this application");

    const shown = await page(token!);
    expect(shown).toContain("Withdraw my application");
    expect(shown).not.toContain('"href":"/portal');
    // Opening it spent and changed nothing.
    expect((await linkOf(who.applicationId)).usedAt).toBeNull();
    expect(await statusOf(who.applicationId)).toBe("active");

    const [first, second] = await Promise.all([post(token!), post(token!)]);
    expect(first.headers.get("referrer-policy")).toBe("no-referrer");
    expect([first.status, second.status]).toEqual([303, 303]);
    expect(await statusOf(who.applicationId)).toBe("withdrawn");
    expect(await withdrawals(who.applicationId)).toHaveLength(1);
    expect((await linkOf(who.applicationId)).usedAt).not.toBeNull();
    expect(await page(token!)).toContain("Your application is withdrawn");
    expect(await page(token!)).not.toContain("Withdraw my application");
  });

  it("still says what happened to a candidate who is signed in", async () => {
    await settings({ candidatePortalEnabled: true });
    const who = await applicant();
    const { token } = await confirmation(who);
    await post(token!);
    const { createPortalSession } = await import("@/lib/portal-auth");
    state.session = await createPortalSession(who.candidateId, workspaceId);
    const shown = await page(token!);
    expect(shown).toContain("Your application is withdrawn");
    expect(shown).toContain(`/portal/applications/${who.applicationId}`);
  });

  it("reads and works the same while a rejection is held back", async () => {
    const plain = await applicant();
    const held = await applicant();
    const { transitionApplications } = await import("@/features/applications/transitions");
    const { allowAllActor } = await import("@/test-support/transition-actor");
    await transitionApplications({
      workspaceId,
      applicationIds: [held.applicationId],
      actor: allowAllActor(fixture.userId),
      transition: { kind: "reject", rejection: { reasonCode: "other", templateId: null, sendEmail: true, emailDelayHours: 24 } },
    });
    expect(await statusOf(held.applicationId)).toBe("rejected");

    const a = await confirmation(plain);
    const b = await confirmation(held);
    expect(await page(b.token!)).toBe(await page(a.token!));
    const answer = async (token: string) => (await post(token)).headers.get("location")!.replace(token, "<token>");
    expect(await answer(b.token!)).toBe(await answer(a.token!));
    expect(await statusOf(plain.applicationId)).toBe("withdrawn");
    expect(await statusOf(held.applicationId)).toBe("withdrawn");
  });

  it.each(["silent", "refusesToRevoke"] as const)(
    "asks to try again and keeps the link when the signature provider is %s",
    async (failure) => {
      const who = await applicant();
      const { token } = await confirmation(who);
      const { offerId } = await fixture.addAcceptedOffer(who.applicationId);
      await db.update(offers).set({ status: "sent", decidedAt: null, decisionSource: null }).where(eq(offers.id, offerId));
      provider[failure] = true;

      const refused = await post(token!);
      expect(refused.headers.get("location")).toBe(`https://ci.example.invalid/c/${token}?retry=1`);
      expect(await statusOf(who.applicationId)).toBe("active");
      expect((await linkOf(who.applicationId)).usedAt).toBeNull();
      expect(await withdrawals(who.applicationId)).toHaveLength(0);
      expect(await page(token!, { retry: "1" })).toContain("Try again in a few minutes");
      expect(await page(token!)).not.toContain("Try again in a few minutes");

      provider[failure] = false;
      await post(token!);
      expect(await statusOf(who.applicationId)).toBe("withdrawn");
    },
  );

  it("keeps the link and says whom to ask once an offer was accepted", async () => {
    const who = await applicant();
    const { token } = await confirmation(who);
    await fixture.addAcceptedOffer(who.applicationId);
    expect(await page(token!)).toContain("You accepted an offer");
    await post(token!);
    expect(await statusOf(who.applicationId)).toBe("active");
    expect((await linkOf(who.applicationId)).usedAt).toBeNull();
  });

  it("answers an unknown address, a changed one and a turned off setting alike", async () => {
    const unknown = await page("A".repeat(43));
    const who = await applicant();
    const { token } = await confirmation(who);

    await settings({ candidateWithdrawEnabled: false });
    expect(await page(token!)).toBe(unknown);
    await post(token!);
    await settings({ candidateWithdrawEnabled: true });
    await db.update(candidates).set({ email: `moved-${who.email}` }).where(eq(candidates.id, who.candidateId));
    expect(await page(token!)).toBe(unknown);
    await post(token!);
    expect(await statusOf(who.applicationId)).toBe("active");
  });
});
