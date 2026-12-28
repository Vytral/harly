import type { NoticeSettings, NoticeVersion } from "./config";

/**
 * The notice about AI use, versioned: a new version whenever what an applicant
 * could read changes. Older versions are kept so a team can say what somebody
 * was shown when they applied. Nothing here states that a text meets any law.
 */

/** Far more edits than a notice sees; the oldest go first. */
export const MAX_NOTICE_VERSIONS = 100;

type Shown = Pick<NoticeSettings, "enabled" | "text" | "versions">;

/** The history a notice has, counting a text saved before versions were kept. */
function historyOf(notice: Shown): NoticeVersion[] {
  if (notice.versions?.length) return notice.versions;
  return notice.text ? [{ version: 1, enabled: notice.enabled, text: notice.text, since: null }] : [];
}

export function nextNoticeVersions(previous: Shown, next: Shown, now: Date): NoticeVersion[] | undefined {
  const history = historyOf(previous);
  const last = history.at(-1);
  const same = last ? last.text === next.text && last.enabled === next.enabled : !next.text;
  if (same) return history.length ? history : undefined;
  return [
    ...history,
    { version: (last?.version ?? 0) + 1, enabled: next.enabled, text: next.text, since: now.toISOString() },
  ].slice(-MAX_NOTICE_VERSIONS);
}

/** The version in place at `at`, or null when none was. */
export function noticeVersionAt(notice: Shown, at: Date): NoticeVersion | null {
  return (
    historyOf(notice).findLast((entry) => entry.since === null || Date.parse(entry.since) <= at.getTime()) ?? null
  );
}

export type AiNoticeFacts = {
  company: string;
  /** Name of the AI service applications are sent to, or null when none is set up. */
  provider: string | null;
  anonymized: boolean;
};

export type AiNoticeSentence =
  | { key: "ai"; values: { company: string; provider: string } }
  | { key: "software"; values: { company: string } }
  | { key: "anonymized" | "person" | "questions" };

/** What a draft says, taken only from how this workspace is configured. */
export function aiNoticeSentences({ company, provider, anonymized }: AiNoticeFacts): AiNoticeSentence[] {
  return [
    provider ? { key: "ai", values: { company, provider } } : { key: "software", values: { company } },
    ...(provider && anonymized ? [{ key: "anonymized" as const }] : []),
    { key: "person" },
    { key: "questions" },
  ];
}
