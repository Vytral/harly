import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { eq } from "drizzle-orm";

import { applications, candidatePortalSessions, createDatabaseClient, user, workspaceSettings } from "@harly/db";

import { E2E_DATABASE_URL, FIXTURE } from "./constants";
import { expect, test } from "./test-fixtures";

/**
 * Opens every page of the app in every language. The browser is sent only the
 * messages its part of the app reads, and draws over what the server drew;
 * `test-fixtures` fails the run on a missing message and on a page whose two
 * drawings differ. So the browser here is nowhere near the server: another time
 * zone, and a machine language that is none of the app's.
 */
const FAR_AWAY = { timezoneId: "Pacific/Chatham", locale: "sv-SE" };
const APP = path.join(process.cwd(), "src/app");
const LOCALES = ["en", "es", "de", "fr", "nl-NL", "pt-BR"];
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";
const INTEGRATION = "{integration}";

type Audience = "staff" | "candidate" | "visitor";

/** The integrations with a page, read from the registry's source. */
const integrations = () =>
  [...readFileSync(path.join(process.cwd(), "src/features/workspaces/integrations-registry.ts"), "utf8").matchAll(/\bslug: "([a-z0-9-]+)"/g)].map((match) => match[1]!);

function routes(dir = APP): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? routes(path.join(dir, entry.name))
      : entry.name === "page.tsx" ? [path.relative(APP, dir)] : [],
  );
}

function audienceOf(route: string): Audience {
  if (/^\((dashboard|fullscreen|onboarding)\)|^(admin|change-password|setup-2fa|no-workspace|oauth)/.test(route)) return "staff";
  return /^\(portal\)\/portal(?!\/(login|access|reset|magic))/.test(route) ? "candidate" : "visitor";
}

async function addresses(applicationId: string, username: string) {
  const values: Record<string, string> = {
    candidateId: FIXTURE.builderCandidateId,
    jobId: FIXTURE.jobId,
    applicationId,
    username,
    workspaceSlug: FIXTURE.workspaceSlug,
    jobSlug: FIXTURE.jobSlug,
    page: "privacy",
    token: "x".repeat(43),
    "...rest": "elsewhere",
  };
  const found = routes().flatMap((route) => {
    const address = route
      .split(path.sep)
      .filter((part) => !/^\(.*\)$/.test(part))
      .map((part) => {
        const name = /^\[(.+)\]$/.exec(part)?.[1];
        if (!name) return part;
        if (name === "slug") return route.includes("integrations") ? INTEGRATION : FIXTURE.jobSlug;
        return values[name] ?? UNKNOWN_ID;
      })
      .join("/");
    const audience = audienceOf(route);
    if (!address.includes(INTEGRATION)) return [{ address: `/${address}`, audience }];
    return integrations().map((slug) => ({ address: `/${address.replace(INTEGRATION, slug)}`, audience }));
  });
  // Addresses nothing answers: the not-found pages.
  for (const [address, audience] of [["/nowhere/at/all", "visitor"], ["/dashboard/nowhere", "staff"], ["/settings/nowhere", "staff"], ["/portal/nowhere", "candidate"]] as const) {
    found.push({ address, audience });
  }
  return found;
}

async function prepare() {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    const [application] = await db
      .select({ id: applications.id, candidateId: applications.candidateId })
      .from(applications)
      .where(eq(applications.workspaceId, FIXTURE.workspaceId))
      .limit(1);
    const [recruiter] = await db.select({ username: user.username }).from(user).where(eq(user.id, FIXTURE.recruiterId));
    const token = randomBytes(32).toString("hex");
    await db.insert(candidatePortalSessions).values({
      workspaceId: FIXTURE.workspaceId,
      candidateId: application?.candidateId ?? FIXTURE.builderCandidateId,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    return { token, pages: await addresses(application?.id ?? UNKNOWN_ID, recruiter?.username ?? "nobody") };
  } finally {
    await sql.end();
  }
}

/** A career site speaks the language its recruiter chose, not the visitor's. */
async function careerLanguage(language: string | null) {
  const { db, sql } = createDatabaseClient(E2E_DATABASE_URL);
  try {
    const where = eq(workspaceSettings.organizationId, FIXTURE.workspaceId);
    const [settings] = await db.select({ config: workspaceSettings.careerPageConfig }).from(workspaceSettings).where(where);
    const config = { ...((settings?.config ?? {}) as Record<string, unknown>) };
    if (language) config.language = language;
    else delete config.language;
    await db.update(workspaceSettings).set({ careerPageConfig: config as never }).where(where);
  } finally {
    await sql.end();
  }
}

test.afterAll(() => careerLanguage(null));

for (const locale of LOCALES) {
  test(`every page has its texts in ${locale}`, async ({ browser, baseURL }) => {
    test.setTimeout(15 * 60_000);
    const { token, pages } = await prepare();
    await careerLanguage(locale);
    const contexts = {} as Record<Audience, Awaited<ReturnType<typeof browser.newContext>>>;
    for (const audience of ["staff", "candidate", "visitor"] as const) {
      const context = await browser.newContext({ baseURL, ...FAR_AWAY, extraHTTPHeaders: { "x-forwarded-for": `198.19.1.${LOCALES.indexOf(locale) + 1}` } });
      await context.addCookies(["harly_locale", "harly_candidate_locale"].map((name) => ({ name, value: locale, url: baseURL! })));
      contexts[audience] = context;
    }
    const signedIn = await contexts.staff.request.post("/api/auth/sign-in/email", {
      headers: { origin: baseURL! },
      data: { email: FIXTURE.recruiterEmail, password: FIXTURE.recruiterPassword },
    });
    expect(signedIn.ok()).toBe(true);
    await contexts.candidate.addCookies([{ name: "harly_portal_session", value: token, url: baseURL! }]);

    const failed: string[] = [];
    const weights: Record<string, number> = {};
    const tabs = { staff: await contexts.staff.newPage(), candidate: await contexts.candidate.newPage(), visitor: await contexts.visitor.newPage() };
    for (const { address, audience } of pages) {
      // Some pages move on by themselves after loading, which cuts the next
      // visit short: take a new tab and ask once more.
      const visit = () => tabs[audience].goto(address, { waitUntil: "load" });
      const response = await visit().catch(async () => {
        await tabs[audience].close();
        tabs[audience] = await contexts[audience].newPage();
        return visit().catch((error) => {
          failed.push(`${address} ${String(error).split("\n")[0]}`);
          return null;
        });
      });
      const tab = tabs[audience];
      if (!response) continue;
      if (response.status() >= 500) failed.push(`${address} ${response.status()}`);
      // Errors are reported while the browser renders the page.
      await tab.waitForTimeout(400);
      if (process.env.PAGE_WEIGHTS && locale === "en") {
        weights[address] = gzipSync(await response.body().catch(() => Buffer.alloc(0))).length;
      }
    }
    for (const context of Object.values(contexts)) await context.close();
    if (process.env.PAGE_WEIGHTS && locale === "en" && existsSync(path.dirname(process.env.PAGE_WEIGHTS))) {
      writeFileSync(process.env.PAGE_WEIGHTS, JSON.stringify(weights, null, 1));
    }
    expect(failed).toEqual([]);
  });
}
