"use client";

import type { WorkspaceBoardBranding } from "@/features/workspaces/board";
import type { JobAlertFormProps } from "@/features/job-alerts/JobAlertForm";
import { JobAlertProvider } from "@/features/job-alerts/slot";

import type { CareerPageConfig, CareerTemplate } from "./config";
import type { Job } from "./types";
import { ThemeWrapper } from "./ThemeWrapper";
import { PlayfulTemplate } from "./templates/PlayfulTemplate";
import { MinimalTemplate } from "./templates/MinimalTemplate";
import { AshbyTemplate } from "./templates/AshbyTemplate";
import { JoinTemplate } from "./templates/JoinTemplate";
import { ShowcaseTemplate } from "./templates/ShowcaseTemplate";

/**
 * Renders the public career page from live config. Switch picks the template
 * component based on config.template, wraps it in ThemeWrapper to apply
 * mode/background/font. All templates receive the same props (config-driven).
 * Greenhouse configs fall back to Minimal.
 */
export function CareerPageRender({
  config,
  workspace,
  jobs,
  boardRoot,
  portalEnabled = false,
  jobAlerts = null,
}: {
  config: CareerPageConfig;
  workspace: WorkspaceBoardBranding & { id: string };
  jobs: Job[];
  boardRoot: string;
  portalEnabled?: boolean;
  /** The job alert form of the board's footer, when it is offered. */
  jobAlerts?: JobAlertFormProps | null;
}) {
  const templateMap = {
    minimal: MinimalTemplate,
    playful: PlayfulTemplate,
    ashby: AshbyTemplate,
    join: JoinTemplate,
    showcase: ShowcaseTemplate,
  } satisfies Record<CareerTemplate, unknown>;

  const TemplateComponent =
    config.template !== "" && config.template in templateMap
      ? templateMap[config.template as keyof typeof templateMap]
      : MinimalTemplate;

  return (
    <ThemeWrapper config={config}>
      <JobAlertProvider value={jobAlerts}>
        <TemplateComponent
          config={config}
          workspace={workspace}
          jobs={jobs}
          boardRoot={boardRoot}
          portalEnabled={portalEnabled}
        />
      </JobAlertProvider>
    </ThemeWrapper>
  );
}
