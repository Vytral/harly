import { useTranslations } from "next-intl";

import { actionMeta } from "../../builder/catalog";

/** An action's name from the catalogue, or what kind of step it is. */
export function useStepLabel() {
  const t = useTranslations("features.automations.activity.kinds");
  const tl = useTranslations("labels.automations");
  return (step: string): string =>
    ["condition", "delay", "approval", "wait", "trigger", "end", "action"].includes(step)
      ? t(step)
      : (actionMeta(step as never, tl)?.label ?? step);
}
