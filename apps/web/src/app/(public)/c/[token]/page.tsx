import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import type { Route } from "next";
import { getTranslations } from "next-intl/server";

import { linkPurposeHandler } from "@/features/candidate-links/purposes";
import { SurveyFields } from "@/features/survey/SurveyFields";
import { maskEmail } from "@/features/candidate-links/purposes/first-entry";
import { readCandidateLink } from "@/features/candidate-links/service";
import { PORTAL_SESSION_COOKIE, resolvePortalSession } from "@/lib/portal-auth";
import { currentOriginHash, passesPortalRateLimit } from "@/lib/portal-rate-limit";
import { CandidateLanguageSelector } from "@/i18n/LanguageSelector";

export const dynamic = "force-dynamic";

const THANKS = ["renewed", "withdrawn", "answered"] as const;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pages.candidateLinks.page");
  return {
    title: t("metadataTitle"),
    // The address is the credential: keep it out of referrers and search indexes.
    referrer: "no-referrer",
    robots: { index: false, follow: false },
  };
}

const primaryClass =
  "h-11 w-full rounded-xl bg-foreground px-4 text-sm font-semibold text-background shadow-sm hover:bg-foreground/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
const linkClass =
  "inline-flex min-h-11 items-center text-sm text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/**
 * Where an emailed candidate link lands. Opening it only reads; the buttons post
 * to `/api/portal/auth/link`.
 */
export default async function CandidateLinkPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ sent?: string | string[]; thanks?: string | string[]; retry?: string | string[] }>;
}) {
  const [{ token }, { sent, thanks, retry }] = await Promise.all([params, searchParams]);
  const t = await getTranslations("pages.candidateLinks.page");

  const origin = await currentOriginHash();
  const allowed = await passesPortalRateLimit(`link-open:${origin}`, [{ limit: 60, windowMs: 60_000 }]);
  // Said without looking the link up, so it is the same for every token.
  // After something that leaves no link to come back to.
  const thanked = THANKS.find((value) => value === thanks);
  const fixed = !allowed ? "busy" : sent ? "sent" : (thanked ?? null);

  const found = fixed ? null : await readCandidateLink(token);
  const view = found
    ? await linkPurposeHandler(found.link.purpose)?.describe(found.link, found.state)
    : null;

  let account: string | null = null;
  let ownSession = false;
  if (view) {
    const raw = (await cookies()).get(PORTAL_SESSION_COOKIE)?.value;
    const session = raw ? await resolvePortalSession(raw) : null;
    if (session && view.signsIn && session.candidateId !== view.signsIn.candidateId) {
      account = maskEmail(session.email);
    }
    ownSession = Boolean(session && found && session.candidateId === found.link.candidateId);
  }
  // Their own link, already spent in this browser: nothing left to ask for.
  // A withdraw link still has something to tell: what happened to the application.
  const done = found?.state === "used" && ownSession && !(found.link.purpose === "withdraw" && view);

  const title = fixed ? t(`${fixed}Title`) : done ? t("doneTitle") : (view?.title ?? t("invalidTitle"));
  const body = fixed ? t(`${fixed}Body`) : done ? t("doneBody") : (view?.body ?? t("invalidBody"));
  const action = done
    ? { href: "/portal/dashboard", label: t("open") }
    : (view?.action ?? (view || thanked ? undefined : { href: "/portal/login", label: t("signIn") }));

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-5 py-12">
      <div className="w-full max-w-sm space-y-5">
        <div role={sent || thanked ? "status" : undefined} className="space-y-2">
          <h1 className="text-2xl font-bold tracking-tight text-foreground text-balance">{title}</h1>
          <p className="text-sm leading-6 text-muted-foreground break-words">{body}</p>
        </div>
        {account ? (
          <p className="rounded-xl bg-muted px-4 py-3 text-sm leading-6 text-foreground break-words">
            {t("switchAccount", { email: account })}
          </p>
        ) : null}
        {retry && view?.submit && !done ? (
          <p role="alert" className="rounded-xl bg-muted px-4 py-3 text-sm leading-6 text-foreground">
            {t("retry")}
          </p>
        ) : null}
        {view?.submit && !done ? (
          <form method="post" action="/api/portal/auth/link">
            <input type="hidden" name="token" value={token} />
            {found?.state === "valid" ? null : <input type="hidden" name="intent" value="renew" />}
            {Object.entries(view.hidden ?? {}).map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            {view.form === "survey" ? <SurveyFields /> : null}
            <button type="submit" className={primaryClass}>
              {view.submit}
            </button>
          </form>
        ) : null}
        {view?.note && !done ? <p className="text-xs leading-5 text-muted-foreground">{view.note}</p> : null}
        {action ? (
          <Link href={action.href as Route} prefetch={false} className={linkClass}>
            {action.label}
          </Link>
        ) : null}
        <div className="flex justify-center">
          <CandidateLanguageSelector />
        </div>
      </div>
    </main>
  );
}
