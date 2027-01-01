import { defineSurface, type Surface } from "../surface";
import type { World } from "../worlds";

const APPLICANT = { firstName: "Casey", lastName: "Doe" };

/**
 * A candidate with no way into the portal yet: the confirmation is delivered
 * again, the same address applies again, and every link they receive is opened,
 * spent and replaced.
 */
async function journey(world: World) {
  const { eq, like } = await import("drizzle-orm");
  const { db, candidateLinks, candidatePortalSessions, rateLimitBuckets } = await import("@harly/db");
  const { sendAlreadyAppliedNotice, renewFirstEntry } = await import("@/features/candidate-links/notices");
  const { enqueueEmailOutbox, processEmailOutbox } = await import("@/lib/email/outbox-processor");
  const { redeemCandidateLink } = await import("@/features/candidate-links/redeem");
  const { readCandidateLink } = await import("@/features/candidate-links/service");
  const Page = (await import("@/app/(public)/c/[token]/page")).default;
  const { host } = await import("../host");

  // As a new applicant: never signed in. The other surfaces get their session back.
  const mine = eq(candidatePortalSessions.candidateId, world.ids.candidate);
  const sessions = await db.select().from(candidatePortalSessions).where(mine);
  await db.delete(candidatePortalSessions).where(mine);
  // Opening a link is limited per origin, which every world of the run shares.
  await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "portal:link-open:%"));

  try {
    const before = host.mailbox.length;
    const id = await enqueueEmailOutbox(
      world.workspaceId,
      "application.received.candidate",
      {
        candidateEmail: world.email,
        candidateFirstName: APPLICANT.firstName,
        applicationId: world.ids.application,
        jobTitle: "Backend Engineer",
        workspaceName: "Northwind",
        workspaceSlug: world.slug,
        portalEnabled: true,
      },
      `links-confirmation-${world.workspaceId}`,
    );
    await processEmailOutbox({ workspaceId: world.workspaceId, ids: [id] });
    await sendAlreadyAppliedNotice({ workspaceId: world.workspaceId, jobId: world.ids.job, email: world.email });
    // A second time the same day: nothing more.
    await sendAlreadyAppliedNotice({ workspaceId: world.workspaceId, jobId: world.ids.job, email: world.email });

    const sent = async () => {
      const mails = [];
      for (const { workspaceId, options } of host.mailbox.slice(before)) {
        if (workspaceId !== world.workspaceId) continue;
        const { toData } = await import("../compare");
        const body = await toData(options.react);
        mails.push({ to: options.to, subject: options.subject, body });
      }
      return mails.sort((a, b) => String(a.subject).localeCompare(String(b.subject)));
    };
    const tokensIn = (value: unknown) => [...new Set(JSON.stringify(value).match(/(?<=\/c\/)[\w-]{43}/g) ?? [])];
    const hide = (value: unknown) => JSON.parse(JSON.stringify(value).replace(/(?<=\/c\/|"token","value":")[\w-]{43}/g, "<token>"));
    const open = async (token: string) => {
      const { toData } = await import("../compare");
      return hide(await toData(await Page({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) })));
    };

    const received = await sent();
    const [first, second] = tokensIn(received);
    const opened = [];
    for (const token of [first, second]) {
      if (token) opened.push({ page: await open(token), state: (await readCandidateLink(token))?.state });
    }
    const spent = first ? await redeemCandidateLink(first) : null;
    const after = first ? await open(first) : null;
    const link = first ? (await readCandidateLink(first))?.link : null;
    if (link) await renewFirstEntry(link);
    const all = hide(await sent());
    const links = await db
      .select({ purpose: candidateLinks.purpose, applicationId: candidateLinks.applicationId, usedAt: candidateLinks.usedAt, revokedAt: candidateLinks.revokedAt })
      .from(candidateLinks)
      .where(eq(candidateLinks.workspaceId, world.workspaceId));
    return {
      mails: all,
      opened,
      spent,
      after,
      links: links.map((row) => ({ ...row, usedAt: Boolean(row.usedAt), revokedAt: Boolean(row.revokedAt) })).map((row) => JSON.stringify(row)).sort(),
    };
  } finally {
    await db.delete(candidatePortalSessions).where(mine);
    if (sessions.length > 0) await db.insert(candidatePortalSessions).values(sessions);
  }
}

/**
 * The confirmation email's withdraw link: the email and the page it opens. The
 * button ends the application, which the portal's withdrawal surface already
 * does once; `withdraw-link.integration.test.ts` presses it while held.
 */
async function withdrawJourney(world: World) {
  const { like } = await import("drizzle-orm");
  const { db, rateLimitBuckets } = await import("@harly/db");
  const { enqueueEmailOutbox, processEmailOutbox } = await import("@/lib/email/outbox-processor");
  const { toData } = await import("../compare");
  const { host } = await import("../host");
  const Page = (await import("@/app/(public)/c/[token]/page")).default;

  await db.delete(rateLimitBuckets).where(like(rateLimitBuckets.key, "portal:link-open:%"));
  const before = host.mailbox.length;
  const id = await enqueueEmailOutbox(
    world.workspaceId,
    "application.received.candidate",
    {
      candidateEmail: world.email,
      candidateFirstName: APPLICANT.firstName,
      applicationId: world.ids.application,
      jobTitle: "Backend Engineer",
      workspaceName: "Northwind",
    },
    `withdraw-confirmation-${world.workspaceId}`,
  );
  await processEmailOutbox({ workspaceId: world.workspaceId, ids: [id] });
  const sent = host.mailbox.slice(before).find((mail) => mail.workspaceId === world.workspaceId);
  const mail = JSON.stringify(sent ? await toData(sent.options.react) : null);
  const token = /(?<=\/c\/)[\w-]{43}/.exec(mail)?.[0] ?? "";
  const hide = (value: unknown) => JSON.parse(JSON.stringify(value).replaceAll(token || "<none>", "<token>"));
  const page = hide(await toData(await Page({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) })));
  return { mail: hide(JSON.parse(mail)), page };
}

export const candidateLinkSurfaces: Surface[] = [
  defineSurface({
    name: "withdraw link in the confirmation email",
    covers: { routes: ["(public)/c/[token]/page.tsx"], emails: ["application.received.candidate"] },
    // Once told, the page says the application is closed.
    reveals: "after",
    acts: true,
    observe: withdrawJourney,
  }),
  defineSurface({
    name: "candidate links, first entry and the repeated application notice",
    covers: {
      routes: ["(public)/c/[token]/page.tsx", "api/portal/auth/link/route.ts"],
      emails: ["application.repeated.candidate", "candidate.entry.link"],
    },
    // Once told, they have no open application to be reminded of.
    reveals: "after",
    acts: true,
    observe: journey,
  }),
];
