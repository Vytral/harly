import { formatInterviewWhen } from "@/lib/email/interview-time";

/**
 * Candidate portal notifications are stored as a `type` and its `params`, and
 * translated when the candidate reads them, in the candidate's language. The
 * stored `title` and `body` are an English fallback for rows written before
 * this existed and for any type the catalog does not know.
 *
 * Catalog layout: `labels.portalNotifications.<key>.title` and, optionally,
 * `.body`, where `<key>` is `portalNotificationKey(type)`.
 */
export type PortalNotificationParams = Record<string, string | number>;

type Translate = {
  (key: string, values?: Record<string, string | number>): string;
  has: (key: string) => boolean;
};

/** `application_rejected` and `offer.sent` become `applicationRejected` and `offerSent`. */
export function portalNotificationKey(type: string): string {
  return type
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part, index) =>
      index === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join("");
}

/** Read stored params defensively: only strings and numbers are values. */
export function readPortalParams(value: unknown): PortalNotificationParams | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const params: PortalNotificationParams = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string" || typeof entry === "number") params[key] = entry;
  }
  return params;
}

/**
 * The title and body to show. A row with params is translated; a row without
 * (written before localization) keeps its stored English text.
 *
 * An interview time is stored as `whenIso` and, optionally, `timeZone`, and is
 * formatted here, so the candidate reads it in their own language.
 */
export function localizePortalNotification(
  row: { type: string; title: string; body: string | null; params: unknown },
  t: Translate,
  locale: string,
): { title: string; body: string | null } {
  const params = readPortalParams(row.params);
  if (!params) return { title: row.title, body: row.body };
  const values: PortalNotificationParams = { ...params };
  if (typeof params.whenIso === "string") {
    const when = new Date(params.whenIso);
    if (!Number.isNaN(when.getTime())) {
      values.when = formatInterviewWhen(
        when,
        typeof params.timeZone === "string" ? params.timeZone : null,
        locale,
      );
    }
  }
  const key = portalNotificationKey(row.type);
  return {
    title: t.has(`${key}.title`) ? t(`${key}.title`, values) : row.title,
    body: t.has(`${key}.body`) ? t(`${key}.body`, values) : row.body,
  };
}
