/**
 * What a person moving candidates is shown about the candidate email: before the
 * move (`MovePreview`) and after it (`MoveEmailReport`). Pure and client-safe;
 * `./move-preview.ts` fills both from `decide()`.
 */
import type { useTranslations } from "next-intl";

import type { SkipReason, StageEmailMode } from "./policy";

/** `status_hidden`: queued mail that delivery drops, so nobody will get it. */
export type MoveSkipReason = SkipReason | "status_hidden";

export type SkipCount = { reason: MoveSkipReason; count: number };

export type MovePreviewRow = {
  applicationId: string;
  /** Null without permission to see candidates, or for a record out of reach. */
  name: string | null;
  email: string | null;
  language: string | null;
  /** Why the application cannot be moved; the whole move is then refused. */
  blocked: "no_access" | "other_job" | null;
  unchanged: boolean;
  /** Why they are not emailed when nobody says anything; null when they are. */
  byDefault: MoveSkipReason | null;
  /** The same when the person moving asks for the email. */
  ifAsked: MoveSkipReason | null;
};

export type MovePreview = {
  mode: StageEmailMode;
  total: number;
  /** Emailed when the choice is left alone. */
  told: number;
  /** Emailed when the person asks for it. */
  toldIfAsked: number;
  skippedByDefault: SkipCount[];
  skippedIfAsked: SkipCount[];
  blocked: number;
  /** Minutes an email waits before it leaves; 0 leaves at once. */
  minutes: number;
  noProvider: boolean;
  /** Where to change a rule that forbids the email, for those who may. */
  ruleHref: string | null;
  rows: MovePreviewRow[];
  page: number;
  pages: number;
  /** One of the emails, written as delivery writes it. */
  sample: {
    language: string;
    /** Null sends under the person who acted. */
    teamName: string | null;
    subject: string;
    html: string;
    templateName: string | null;
    /** True when identities are masked, so an invented name stands in. */
    masked: boolean;
  } | null;
  /** Notified inside Harly. `names` is null without permission to see members. */
  team: {
    count: number;
    names: string[] | null;
    /** Of those, how many the stage's team rule names. */
    byRule: number;
  };
};

/**
 * What the confirmation sends. Undefined leaves it to the rule in force when the
 * move is saved, which is what an untouched box that started ticked means, so a
 * stale dialog never sends more than the rule then allows.
 */
export function notifyChoice(
  preview: Pick<MovePreview, "told" | "toldIfAsked"> | null,
  checked: boolean | null,
): boolean | undefined {
  if (!preview) return undefined;
  if (preview.toldIfAsked === 0) return false;
  const byDefault = preview.told > 0;
  const on = checked ?? byDefault;
  return on && byDefault ? undefined : on;
}

export type MoveEmailReport = {
  mode: StageEmailMode;
  /** Ids of the emails still waiting, which can be stopped. */
  waiting: string[];
  minutes: number;
  /** Queued to leave at once. */
  sending: number;
  skipped: SkipCount[];
  ruleHref: string | null;
};

export type MoveNotice =
  | { kind: "waiting"; ids: string[]; minutes: number }
  | { kind: "off"; href: string | null }
  | { kind: "sending"; count: number }
  | { kind: "skipped"; reason: "offer_not_sent" | "no_address" | "suppressed" | "status_hidden"; count: number }
  | null;

const EXPLAINED = ["offer_not_sent", "no_address", "suppressed", "status_hidden"] as const;

/**
 * What to say after a move. Under `ask`, or with no rule, a move says nothing
 * new: those keep what each screen did before.
 */
export function moveNotice(report: MoveEmailReport): MoveNotice {
  if (report.waiting.length > 0) {
    return { kind: "waiting", ids: report.waiting, minutes: report.minutes };
  }
  if (report.mode === "never") {
    return report.skipped.some((item) => item.reason === "policy_never")
      ? { kind: "off", href: report.ruleHref }
      : null;
  }
  if (report.mode !== "automatic") return null;
  if (report.sending > 0) return { kind: "sending", count: report.sending };
  for (const reason of EXPLAINED) {
    const found = report.skipped.find((item) => item.reason === reason);
    if (found) return { kind: "skipped", reason, count: found.count };
  }
  return null;
}

/** A quiet move offers to email the candidate only where the rule leaves that to a person. */
export function mayOfferEmail(report: MoveEmailReport | undefined): boolean {
  return !report || report.mode === "legacy" || report.mode === "ask";
}

/** The toast of a move notice, as data: the board queue shows it outside React. */
export type MoveNoticeToast = {
  message: string;
  action?:
    | {
        kind: "stop";
        label: string;
        workspaceId: string;
        eventIds: string[];
        stopped: (count: number) => string;
        tooLate: (stopped: number, late: number) => string;
        failedMessage: string;
      }
    | { kind: "link"; label: string; href: string };
};

/** `t` is `labels.pipeline.board`. Null when the move needs no notice. */
export function moveNoticeToast(
  report: MoveEmailReport | undefined,
  move: {
    workspaceId: string;
    stage: string;
    /** The candidate's name, when only one application moved. */
    name?: string;
  },
  t: ReturnType<typeof useTranslations>,
): MoveNoticeToast | null {
  const notice = report ? moveNotice(report) : null;
  if (!notice) return null;
  const { stage, name } = move;
  switch (notice.kind) {
    case "waiting": {
      const values = { stage, minutes: notice.minutes };
      return {
        message:
          name && notice.ids.length === 1
            ? t("moveEmail.waitingOne", { ...values, name })
            : t("moveEmail.waitingMany", { ...values, count: notice.ids.length }),
        action: {
          kind: "stop",
          label: t("moveEmail.stop"),
          workspaceId: move.workspaceId,
          eventIds: notice.ids,
          stopped: (count) => t("moveEmail.stopped", { count }),
          tooLate: (stopped, late) => t("moveEmail.tooLate", { stopped, late }),
          failedMessage: t("moveEmail.stopFailed"),
        },
      };
    }
    case "off":
      return {
        message: name ? t("moveEmail.offOne", { stage, name }) : t("moveEmail.offMany", { stage }),
        ...(notice.href
          ? { action: { kind: "link", label: t("moveEmail.changeRule"), href: notice.href } }
          : {}),
      };
    case "sending":
      return { message: t("moveEmail.sending", { stage, count: notice.count }) };
    case "skipped":
      return { message: t(`moveEmail.skipped.${notice.reason}`, { stage, count: notice.count }) };
  }
}
