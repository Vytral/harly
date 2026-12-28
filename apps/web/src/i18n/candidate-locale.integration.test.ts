/** The language a candidate picks on the portal and on personal links (database). */
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { applications, candidateLinks, candidates, db, interviewInvitations, jobAlertSubscriptions } from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

const request = vi.hoisted(() => ({ cookies: new Map<string, string>(), headers: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (request.cookies.has(name) ? { value: request.cookies.get(name)! } : undefined),
    set: (name: string, value: string) => void request.cookies.set(name, value),
  }),
  headers: async () => ({ get: (name: string) => request.headers.get(name) ?? null }),
}));
vi.mock("next-intl/server", () => ({ getRequestConfig: (callback: unknown) => callback }));

import { issueCandidateLink } from "@/features/candidate-links/service";
import { invitationToken } from "@/features/scheduling/token";
import { createPortalSession, PORTAL_SESSION_COOKIE } from "@/lib/portal-auth";
import { REQUEST_PATHNAME_HEADER } from "@/lib/proxy-routes";

import { setCandidateLocale } from "./actions";
import { CANDIDATE_LOCALE_COOKIE } from "./candidate-locale";
import configureRequest from "./request";

const locale = async () => (await (configureRequest as unknown as () => Promise<{ locale: string }>)()).locale;
const visit = (pathname: string) => request.headers.set(REQUEST_PATHNAME_HEADER, pathname);

describe.skipIf(!runPipelineIntegration)("candidate language (database)", () => {
  const fixtures: PipelineFixture[] = [];
  let fixture: PipelineFixture;
  let candidateId: string;

  beforeEach(async () => {
    request.cookies.clear();
    request.headers.clear();
    fixture = await createPipelineFixture();
    fixtures.push(fixture);
    ({ candidateId } = await fixture.addApplication({ stageId: fixture.stages.applied!.id }));
  });
  afterAll(async () => {
    for (const each of fixtures) await each.cleanup();
  });

  const stored = async (id = candidateId) =>
    (await db.select({ locale: candidates.preferredEmailLocale }).from(candidates).where(eq(candidates.id, id)))[0]!.locale;
  const signIn = async () =>
    request.cookies.set(PORTAL_SESSION_COOKIE, await createPortalSession(candidateId, fixture.workspaceId));

  it("is remembered before signing in, and leaves the team's language alone", async () => {
    request.cookies.set("harly_locale", "de");
    visit("/portal/login");
    expect(await locale()).toBe("de");

    await setCandidateLocale("fr");
    expect(await locale()).toBe("fr");
    expect(request.cookies.get("harly_locale")).toBe("de");
    visit("/dashboard/candidates");
    expect(await locale()).toBe("de");
    // Nobody is signed in: there is no record to write on.
    expect(await stored()).toBeNull();
  });

  it("is kept on the record of whoever is signed in, and opens their portal in it", async () => {
    await signIn();
    visit("/portal/dashboard");
    await setCandidateLocale("es");
    expect(await stored()).toBe("es");

    // Another browser.
    request.cookies.delete(CANDIDATE_LOCALE_COOKIE);
    request.cookies.set("harly_locale", "de");
    expect(await locale()).toBe("es");
  });

  it("belongs to the person a personal link names, not to whoever is signed in", async () => {
    const other = await fixture.addApplication({ stageId: fixture.stages.applied!.id });
    await signIn();
    const link = await issueCandidateLink(db, {
      workspaceId: fixture.workspaceId,
      purpose: "withdraw",
      candidateId: other.candidateId,
      applicationId: other.applicationId,
      ttlMs: 60_000,
    });
    visit(`/c/${link.raw}`);
    await setCandidateLocale("nl-NL");
    expect(await stored(other.candidateId)).toBe("nl-NL");
    expect(await stored()).toBeNull();

    request.cookies.clear();
    expect(await locale()).toBe("nl-NL");
    // An address that names nobody answers in the visitor's own language.
    visit(`/c/${"A".repeat(43)}`);
    expect(await locale()).toBe("en");
  });

  it.each([
    ["spent", { usedAt: new Date() }],
    ["expired", { expiresAt: new Date(Date.now() - 1000) }],
  ])("changes only the page from a %s personal link", async (_, past) => {
    const link = await issueCandidateLink(db, {
      workspaceId: fixture.workspaceId,
      purpose: "withdraw",
      candidateId,
      applicationId: (await db.select({ id: applications.id }).from(applications).where(eq(applications.candidateId, candidateId)))[0]!.id,
      ttlMs: 60_000,
    });
    await db.update(candidateLinks).set(past).where(eq(candidateLinks.id, link.id));
    await signIn();
    visit(`/c/${link.raw}`);
    await setCandidateLocale("fr");
    expect(await stored()).toBeNull();
    expect(request.cookies.get(CANDIDATE_LOCALE_COOKIE)).toBe("fr");
  });

  it("changes only the page from a booking link that was withdrawn", async () => {
    const [application] = await db.select().from(applications).where(eq(applications.candidateId, candidateId));
    const [invitation] = await db
      .insert(interviewInvitations)
      .values({
        workspaceId: fixture.workspaceId,
        applicationId: application!.id,
        candidateId,
        jobId: application!.jobId,
        rules: {} as never,
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    visit(`/schedule/${invitationToken(invitation!.id, 1)}`);
    await setCandidateLocale("es");
    expect(await stored()).toBe("es");

    await db.update(interviewInvitations).set({ status: "revoked" }).where(eq(interviewInvitations.id, invitation!.id));
    await setCandidateLocale("fr");
    expect(await stored()).toBe("es");
  });

  it("follows a job alert subscriber to their emails", async () => {
    const [subscription] = await db
      .insert(jobAlertSubscriptions)
      .values({ workspaceId: fixture.workspaceId, email: "alerts@example.test", emailHash: "a".repeat(64), locale: "de" })
      .returning({ id: jobAlertSubscriptions.id });
    const { createAlertToken } = await import("@/features/job-alerts/token");
    visit(`/job-alerts/${createAlertToken({ workspaceId: fixture.workspaceId, subscriptionId: subscription!.id })}`);
    expect(await locale()).toBe("de");
    await setCandidateLocale("pt-BR");
    const [row] = await db.select().from(jobAlertSubscriptions).where(eq(jobAlertSubscriptions.id, subscription!.id));
    expect(row!.locale).toBe("pt-BR");
  });

  it("refuses a language it does not have, and a page that is the team's", async () => {
    visit("/portal/login");
    await expect(setCandidateLocale("xx")).rejects.toThrow();
    visit("/dashboard");
    await expect(setCandidateLocale("fr")).rejects.toThrow();
    expect(request.cookies.has(CANDIDATE_LOCALE_COOKIE)).toBe(false);
  });
});
