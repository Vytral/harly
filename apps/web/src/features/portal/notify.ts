import "server-only";

import { candidatePortalNotifications, db } from "@harly/db";

import { messagesFor } from "@/i18n/catalogs";
import { translatorFor } from "@/i18n/translator";
import { formatInterviewWhen } from "@/lib/email/interview-time";

import { portalNotificationKey, type PortalNotificationParams } from "./notification-copy";

/** The database or a transaction, so a notification can be written with the change it reports. */
type PortalNotificationExecutor = Pick<typeof db, "insert">;

type CommonInput = {
  workspaceId: string;
  candidateId: string;
  type: string;
  href?: string | null;
  metadata?: Record<string, unknown>;
  /** Defaults to the shared database. Pass a transaction to write atomically. */
  database?: PortalNotificationExecutor;
};

/**
 * Create a candidate portal notification as a `type` plus `params`, translated
 * when the candidate reads it (see `localizePortalNotification`). This is the
 * way every producer should create one: the recruiter who triggers the event
 * does not decide the candidate's language.
 *
 * The English title and body are stored as a fallback only. `params` take
 * strings and numbers; give an interview time as `whenIso` (and `timeZone`),
 * not as formatted text. Never put an internal stage name in `params`:
 * resolve it with `candidateFacingStageName` first.
 *
 * In-app delivery always works, with or without outgoing email, so a candidate
 * sees updates inside the portal even when the company has no mail configured.
 */
export async function createLocalizedPortalNotification(
  input: CommonInput & { params?: PortalNotificationParams },
): Promise<void> {
  const params = input.params ?? {};
  const fallback = englishCopy(input.type, params);
  await (input.database ?? db).insert(candidatePortalNotifications).values({
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
    type: input.type,
    title: fallback.title,
    body: fallback.body,
    href: input.href ?? null,
    params,
    metadata: input.metadata ?? {},
  });
}

type CatalogEntry = { title?: string; body?: string };

/** The English text stored next to the params. An unknown type falls back to the type itself. */
function englishCopy(
  type: string,
  params: PortalNotificationParams,
): { title: string; body: string | null } {
  const key = portalNotificationKey(type);
  const catalog = (
    messagesFor("en") as { labels: { portalNotifications?: Record<string, CatalogEntry> } }
  ).labels.portalNotifications;
  const entry = catalog?.[key];
  if (!entry?.title) return { title: type, body: null };
  const values: PortalNotificationParams = { ...params };
  // The English fallback shows an interview time in UTC; the candidate's own view formats it for them.
  if (typeof params.whenIso === "string") {
    const when = new Date(params.whenIso);
    if (!Number.isNaN(when.getTime())) {
      values.when = formatInterviewWhen(
        when,
        typeof params.timeZone === "string" ? params.timeZone : null,
        "en",
      );
    }
  }
  const t = translatorFor("en", `labels.portalNotifications.${key}`);
  return { title: t("title", values), body: entry.body ? t("body", values) : null };
}

/**
 * Create a notification with fixed English text. Kept for existing callers;
 * new code should use `createLocalizedPortalNotification`.
 */
export async function createCandidatePortalNotification(input: {
  workspaceId: string;
  candidateId: string;
  type: string;
  title: string;
  body?: string | null;
  href?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  await db.insert(candidatePortalNotifications).values({
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
    type: input.type,
    title: input.title,
    body: input.body ?? null,
    href: input.href ?? null,
    metadata: input.metadata ?? {},
  });
}
