import { notFound } from "next/navigation";

import { isDemoMode } from "@harly/config";

import { ApplyForm } from "@/features/applications/ApplyForm";
import { canEmailDraftLinks } from "@/features/applications/drafts/mail";
import { isSelfIdentificationEnabled, resolveNotices } from "@/features/compliance/config";
import { getAccommodationContact } from "@/features/compliance/data";
import { resolveSelfIdForm } from "@/features/compliance/self-id-form";
import { JobChrome } from "@/features/career-page/job/JobChrome";
import { normalizeJobApplicationConfig } from "@/features/jobs/config";
import { getPublicJobDetail } from "@/features/jobs/data";
import { getWorkspaceAiConfig } from "@/lib/ai/config";
import { resolveCaptchaSiteKey } from "@/lib/captcha";
import { getSinglePortalWorkspace, isPortalEnabled } from "@/lib/portal-auth";
import { getLocale } from "@/i18n/server";

/**
 * The hosted application page. The workspace-scoped board route and the
 * site-root route render this same component, so the form, the consent notice
 * and the chrome cannot drift apart. `boardRoot` and `legalBasePath` are the
 * only things that differ between the two entry points.
 */
export async function PublicApplyPage({
  workspaceSlug,
  jobSlug,
  boardRoot,
  legalBasePath,
}: {
  workspaceSlug: string;
  jobSlug: string;
  boardRoot: string;
  legalBasePath?: string;
}) {
  const detail = await getPublicJobDetail({ workspaceSlug, jobSlug });
  if (!detail) notFound();
  const { job, workspace, config, compliance } = detail;
  const applicationConfig = normalizeJobApplicationConfig(job.applicationConfig);
  const [captcha, portalEnabled, locale, portalWorkspace, aiConfig, draftEmailEnabled, accommodationContact] = await Promise.all([
    resolveCaptchaSiteKey(workspace.id),
    isPortalEnabled(),
    getLocale(),
    getSinglePortalWorkspace(),
    isDemoMode() ? null : getWorkspaceAiConfig(workspace.id),
    canEmailDraftLinks(workspace.id),
    getAccommodationContact(workspace.id),
  ]);

  return (
    <JobChrome
      config={config}
      workspace={workspace}
      job={job}
      boardRoot={boardRoot}
      activeTab="application"
      portalEnabled={portalEnabled}
    >
      <ApplyForm
        aiResumeReading={Boolean(aiConfig)}
        draftEmailEnabled={draftEmailEnabled}
        jobSlug={job.slug}
        workspaceSlug={workspace.slug}
        showPortalOnSuccess={portalWorkspace?.id === workspace.id}
        applicationConfig={applicationConfig}
        companyName={workspace.name}
        selfIdForm={
          isSelfIdentificationEnabled(compliance, applicationConfig.compliance)
            ? resolveSelfIdForm(compliance.selfIdentification, locale)
            : null
        }
        notices={resolveNotices(compliance, applicationConfig.compliance, "form")}
        accommodationContact={accommodationContact}
        variant={
          config.template === "ashby"
            ? "ashby"
            : config.template === "join"
              ? "join"
              : config.template === "playful"
                ? "playful"
                : "default"
        }
        captchaProvider={captcha?.provider ?? null}
        captchaSiteKey={captcha?.siteKey ?? null}
        legalConfigured={workspace.legalConfigured}
        phoneCountry={job.jobLocationCountry ?? null}
        consentCheckboxText={workspace.consentCheckboxText}
        legalPages={workspace.legalPages}
        legalBasePath={legalBasePath}
      />
    </JobChrome>
  );
}
