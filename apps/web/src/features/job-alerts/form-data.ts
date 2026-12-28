import "server-only";

import { resolveCaptchaSiteKey } from "@/lib/captcha";

import type { JobAlertFormProps } from "./JobAlertForm";
import { filterOptions } from "./matching";
import { jobAlertsAvailable, jobAlertsEnabled } from "./service";

/**
 * What the board's form needs, or null when it is not shown. The builder and
 * the draft preview get an inert one, so the page looks as it will.
 */
export async function getJobAlertForm(
  workspace: { id: string; slug: string; legalPages: Record<string, string> | null },
  jobs: { department: string | null; location: string | null }[],
  { inert = false }: { inert?: boolean } = {},
): Promise<JobAlertFormProps | null> {
  const shown = inert ? await jobAlertsEnabled(workspace.id) : await jobAlertsAvailable(workspace.id);
  if (!shown) return null;
  return {
    workspaceSlug: workspace.slug,
    options: filterOptions(jobs),
    captcha: inert ? null : await resolveCaptchaSiteKey(workspace.id),
    hasPrivacyPolicy: Boolean(workspace.legalPages?.privacyPolicy),
    inert,
  };
}
