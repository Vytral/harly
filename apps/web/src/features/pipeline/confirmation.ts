import type { useTranslations } from "next-intl";

type Translator = ReturnType<typeof useTranslations>;

/** Copy for the ConfirmDialog version of the bulk hire or reject prompt. */
export function bulkDecisionConfirmCopy(
  t: Translator,
  status: "hired" | "rejected",
  count: number,
) {
  const hire = status === "hired";
  return {
    tone: hire ? ("default" as const) : ("destructive" as const),
    title: hire ? t("hireTitle", { count }) : t("rejectTitle", { count }),
    description: hire
      ? t("hireDescription", { count })
      : t("rejectDescription", { count }),
    confirmLabel: hire ? t("hireConfirm", { count }) : t("rejectConfirm", { count }),
  };
}

export type DecisionStatus = "hired" | "active" | "withdrawn";

/**
 * Copy for confirming a hire, reactivation or withdrawal, whichever screen it
 * comes from. Rejecting is not here: it always opens the rejection dialog. With
 * `target` (one application) the prompt names the person and the job.
 */
export function decisionConfirmCopy(
  t: Translator,
  status: DecisionStatus,
  count: number,
  target?: { name: string; job?: string | null },
) {
  const single = count === 1 && target;
  const values = { count, name: target?.name ?? "", job: target?.job ?? "" };
  const key = { hired: "hire", active: "reactivate", withdrawn: "withdraw" }[status];
  return {
    tone: status === "withdrawn" ? ("warning" as const) : ("default" as const),
    title: t(single ? `${key}SingleTitle` : `${key}Title`, values),
    description: t(single ? `${key}SingleDescription` : `${key}Description`, values),
    // One person: the button says the decision ("Mark as hired"), not a count.
    confirmLabel: t(single && status === "hired" ? "hireSingleConfirm" : `${key}Confirm`, values),
  };
}
