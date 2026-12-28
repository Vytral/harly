import { emailRuleSection } from "./email-rule.fields";
import { candidateNextStepSection } from "./candidate-next-step.fields";
import { candidateResponseDaysSection } from "./candidate-response-days.fields";
import { emailSection } from "./email.fields";
import type { StageSection } from "./fields-types";
import { interviewTypeSection } from "./interview-type.fields";
import { publicNameSection } from "./public-name.fields";
import { slaSection } from "./sla.fields";
import { teamNoticeSection } from "./team-notice.fields";

export type { StageSection, StageSectionProps } from "./fields-types";

/**
 * The stage settings a row of the stage editor shows below name, colour and
 * kind. How to add one, and the shared save contract: `./settings.ts`.
 */
export const jobStageSections: readonly StageSection[] = [
  emailSection,
  emailRuleSection,
  teamNoticeSection,
  publicNameSection,
  slaSection,
  candidateNextStepSection,
  candidateResponseDaysSection,
  interviewTypeSection,
];

export function visibleStageSections(region: StageSection["region"], stage: Parameters<NonNullable<StageSection["isVisible"]>>[0]) {
  return jobStageSections
    .filter((section) => section.region === region && (section.isVisible?.(stage) ?? true))
    .sort((a, b) => a.order - b.order);
}
