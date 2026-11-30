import { useTranslations } from "next-intl";

import {
  applicationStatusLabel,
  stageLabel,
  type ApplicationStatusKey,
} from "@/features/pipeline/stage-label";

/**
 * The one way screens label a stage: a default-named stage in the viewer's
 * language, a custom name unchanged. Display only; decisions use the stage kind.
 */
export function useStageLabel() {
  const t = useTranslations("labels.pipeline.stages");
  return (name: string) => stageLabel(name, (key) => t(key));
}

/** The one way screens label an application status (Active, Hired, ...). */
export function useApplicationStatusLabel() {
  const t = useTranslations("ui.statusBadge");
  return (status: ApplicationStatusKey) => applicationStatusLabel(status, (key) => t(key));
}
