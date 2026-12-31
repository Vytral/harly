import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

import { eq } from "drizzle-orm";

import {
  applications,
  candidatePortalSessions,
  candidates,
  createDatabaseClient,
  interviews,
  tasks,
  user,
  workspaceSettings,
} from "@harly/db";

import { E2E_BASE_URL, E2E_DATABASE_URL, FIXTURE, STAGE_IDS } from "./constants";
import { expect, test, type Page } from "./test-fixtures";

// The accessibility gate: every page below, in both themes, on a desktop and a
// phone, has no serious or critical WCAG A/AA violation, one main landmark and
// one first-level heading, and does not scroll sideways. A finding that cannot be fixed yet goes in
// ALLOWED with its reason; an entry that no longer happens fails the test, so
// the list only shrinks.
//
// Not visited, because they need a record or a token this test does not make:
// invitation, join, job-alert, signing, scheduling, email-change and magic
// links; a document, a template, an import run, an automation or its run, an
// interview kit; first-time setup, onboarding and OAuth consent. One
// experimental axe rule (label-content-name-mismatch) is off.
const ALLOWED: Record<string, string> = {};

const AXE = readFileSync(createRequire(__filename).resolve("axe-core/axe.min.js"), "utf8");
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const STRUCTURE = ["landmark-one-main", "page-has-heading-one"];

const seeded = { candidateId: randomUUID(), applicationId: randomUUID(), token: randomBytes(32).toString("hex"), username: "" };

async function withDb<T>(work: (db: ReturnType<typeof createDatabaseClient>["db"]) => Promise<T>) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    return await work(db);
  } finally {
    await sql.end({ timeout: 1 });
  }
}

test.beforeAll(async () => {
  await withDb(async (db) => {
    await db
      .update(workspaceSettings)
      .set({ candidatePortalEnabled: true, candidateMessagesEnabled: true })
      .where(eq(workspaceSettings.organizationId, FIXTURE.workspaceId));
    const [recruiter] = await db.select({ username: user.username }).from(user).where(eq(user.id, FIXTURE.recruiterId));
    seeded.username = recruiter?.username ?? "";
    await db.insert(candidates).values({
      id: seeded.candidateId,
      workspaceId: FIXTURE.workspaceId,
      firstName: "Axel",
      lastName: "Accessible",
      email: `a11y-${seeded.candidateId}@harly-e2e.test`,
    });
    await db.insert(applications).values({
      id: seeded.applicationId,
      workspaceId: FIXTURE.workspaceId,
      candidateId: seeded.candidateId,
      jobId: FIXTURE.jobId,
      currentStageId: STAGE_IDS[2],
    });
    await db.insert(interviews).values({
      workspaceId: FIXTURE.workspaceId,
      applicationId: seeded.applicationId,
      jobId: FIXTURE.jobId,
      candidateId: seeded.candidateId,
      interviewerId: FIXTURE.recruiterId,
      scheduledAt: new Date(Date.now() + 3_600_000),
    });
    await db.insert(tasks).values({
      workspaceId: FIXTURE.workspaceId,
      applicationId: seeded.applicationId,
      title: "Ask about the notice period",
      ownerId: FIXTURE.recruiterId,
      dueDate: new Date(),
      createdById: FIXTURE.recruiterId,
    });
    await db.insert(candidatePortalSessions).values({
      workspaceId: FIXTURE.workspaceId,
      candidateId: seeded.candidateId,
      tokenHash: createHash("sha256").update(seeded.token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
  });
});
test.afterAll(async () => {
  await withDb((db) => db.delete(candidates).where(eq(candidates.id, seeded.candidateId)));
});

type Finding = { rule: string; impact: string; nodes: string[] };

async function scan(page: Page, where: string, found: Map<string, Finding>) {
  // Skeletons stand in for content that has not arrived.
  await page.waitForLoadState("networkidle");
  await expect(page.locator('[aria-busy="true"]:visible')).toHaveCount(0);
  await page.evaluate(AXE);
  const violations = await page.evaluate(
    async ({ tags, structure }) => {
      const axe = (window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; impact: string; nodes: { target: string[]; html: string; failureSummary?: string }[] }[] }> } }).axe;
      // Experimental in axe, so not part of the standard: a control's spoken name
      // beside a shortcut hint or an avatar initial.
      const rules = { "label-content-name-mismatch": { enabled: false } };
      const results = await axe.run(document, { runOnly: { type: "tag", values: tags }, rules });
      const more = await axe.run(document, { runOnly: { type: "rule", values: structure } });
      return [...results.violations.filter((v) => v.impact === "serious" || v.impact === "critical"), ...more.violations].map((v) => ({
        rule: v.id,
        impact: v.impact,
        nodes: v.nodes.slice(0, 5).map((n) => `${n.target.join(" ")} :: ${n.html.slice(0, 160)} :: ${(n.failureSummary ?? "").replace(/\s+/g, " ").slice(0, 200)}`),
      }));
    },
    { tags: TAGS, structure: STRUCTURE },
  );
  for (const violation of violations) found.set(`${where} ${violation.rule}`, violation);
  const wider = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wider > 0) found.set(`${where} sideways-scroll`, { rule: "sideways-scroll", impact: "serious", nodes: [`${wider}px wider than the window`] });
}

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(FIXTURE.recruiterEmail);
  await page.locator("input#password").fill(FIXTURE.recruiterPassword);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 60_000 });
}

const staff = () => [
  "/dashboard",
  "/dashboard/jobs",
  `/dashboard/jobs/${FIXTURE.jobId}`,
  "/dashboard/candidates",
  `/dashboard/candidates/${seeded.candidateId}`,
  `/dashboard/pipeline?jobId=${FIXTURE.jobId}`,
  `/dashboard/pipeline?jobId=${FIXTURE.jobId}&view=list`,
  "/dashboard/talent-pool",
  "/dashboard/tasks",
  "/dashboard/calendars",
  "/dashboard/offers",
  "/dashboard/documents",
  "/dashboard/reports",
  "/dashboard/inbox",
  "/dashboard/automations",
  "/dashboard/templates",
  "/people",
  "/account",
  "/settings",
  "/settings/ai",
  "/settings/ai-agents",
  "/settings/developers",
  "/settings/email",
  "/settings/hiring",
  "/settings/integrations",
  "/settings/legal",
  "/settings/members",
  "/settings/notifications",
  "/settings/portal",
  "/settings/roles",
  "/settings/security",
  "/settings/signature",
  "/dashboard/jobs/new",
  `/dashboard/jobs/${FIXTURE.jobId}/edit`,
  "/dashboard/career-page",
  "/dashboard/approvals",
  "/dashboard/automations/why",
  `/dashboard/candidates/${seeded.candidateId}/access-export`,
  "/dashboard/candidates/duplicates",
  "/dashboard/candidates/import",
  "/dashboard/document-templates",
  `/dashboard/jobs/${FIXTURE.jobId}/compare`,
  `/dashboard/jobs/${FIXTURE.jobId}/criteria`,
  `/dashboard/jobs/${FIXTURE.jobId}/interview-kits`,
  "/dashboard/notifications",
  "/dashboard/replies",
  "/dashboard/reports/evaluation",
  "/dashboard/review",
  "/dashboard/tasks/feedback",
  `/people/${seeded.username}`,
  "/settings/ai/configure",
  "/settings/ai/usage",
  "/settings/email/configure",
  "/settings/email/log",
  "/settings/email/replies",
  "/settings/integrations/slack",
  "/settings/updates",
  "/dashboard/nothing-here",
];
const visitor = () => [
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/jobs",
  `/jobs/${FIXTURE.jobSlug}`,
  `/apply/${FIXTURE.jobSlug}`,
  `/board/${FIXTURE.workspaceSlug}`,
  `/board/${FIXTURE.workspaceSlug}/jobs/${FIXTURE.jobSlug}`,
  `/board/${FIXTURE.workspaceSlug}/apply/${FIXTURE.jobSlug}`,
  "/legal",
  "/legal/privacy",
  "/portal/login",
];
const portal = () => ["/portal/dashboard", "/portal/applications", `/portal/applications/${seeded.applicationId}`, "/portal/profile", "/portal/jobs", `/portal/jobs/${FIXTURE.jobId}`, "/portal/notifications"];

const ids = (route: string) => route.replaceAll(seeded.candidateId, "[candidate]").replaceAll(seeded.applicationId, "[application]").replaceAll(FIXTURE.jobId, "[job]").replaceAll(`/people/${seeded.username}`, "/people/[username]");

for (const [size, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  for (const scheme of ["light", "dark"] as const) {
    test(`no serious accessibility violation on a ${size} in the ${scheme} theme`, async ({ page, context }) => {
      test.setTimeout(900_000);
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      const found = new Map<string, Finding>();
      const visit = async (route: string) => {
        try {
          await page.goto(route);
          await scan(page, ids(route), found);
        } catch (error) {
          found.set(`${ids(route)} not-scanned`, { rule: "not-scanned", impact: "serious", nodes: [String(error).slice(0, 200)] });
        }
      };

      for (const route of visitor()) await visit(route);
      await context.addCookies([{ name: "harly_portal_session", value: seeded.token, url: E2E_BASE_URL }]);
      for (const route of portal()) await visit(route);
      await signIn(page);
      for (const route of staff()) await visit(route);

      // A tablet held upright, where the document toolbar is at its tightest.
      if (size === "desktop") {
        await page.setViewportSize({ width: 820, height: 1180 });
        await page.goto("/dashboard/documents");
        await scan(page, "820:/dashboard/documents", found);
        await page.setViewportSize(viewport);
      }

      // What only exists once opened.
      await page.goto("/dashboard/candidates");
      await page.waitForLoadState("networkidle");
      await page.getByRole("button", { name: "Add candidate" }).first().click();
      await expect(page.getByRole("dialog", { name: "Add candidate" })).toBeVisible();
      await scan(page, "dialog:add-candidate", found);
      await page.keyboard.press("Escape");
      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.getByRole("dialog")).toBeVisible();
      await scan(page, "dialog:command-menu", found);

      if (process.env.A11Y_REPORT) {
        writeFileSync(`${process.env.A11Y_REPORT}/${size}-${scheme}.json`, JSON.stringify(Object.fromEntries(found), null, 1));
      }
      const seen = [...found.keys()].sort();
      expect(seen.filter((key) => !ALLOWED[key]), "new accessibility violations").toEqual([]);
      expect(Object.keys(ALLOWED).filter((key) => !found.has(key)).sort(), "fixed: remove from ALLOWED").toEqual([]);
    });
  }
}
