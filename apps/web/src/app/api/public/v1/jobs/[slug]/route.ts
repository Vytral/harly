import { getPublicJobDetail } from "@/features/jobs/data";
import { getPublicJobApplicationContext } from "@/features/applications/data";
import { serializePublicJob } from "@/features/jobs/service";
import { ApiError } from "@harly/api";
import { resolvePublicWorkspace } from "@/server/api/public";
import { getPublicBoardLinks } from "@/lib/public-urls";
import { getCareerSiteLocale } from "@/features/career-page/site-locale";
import { embedWidgetStrings } from "@/features/career-page/widget-strings";
import { defaultLocale } from "@/i18n/config";
import { clientIp, enforceRateLimit } from "@/server/api/ratelimit";
import { apiOk, corsPreflight, withApi } from "@/server/api/respond";
import { resolveCaptchaSiteKey } from "@/lib/captcha";

export const runtime = "nodejs";

type Context = { params: Promise<{ slug: string }> };

/** GET /api/public/v1/jobs/{slug} , job detail + application config (CORS-open). */
export const GET = withApi(async (request, context) => {
  await enforceRateLimit(`public:job:${clientIp(request)}`, {
    limit: 120,
    windowMs: 60_000,
  });

  const { slug } = await (context as Context).params;
  const workspace = await resolvePublicWorkspace(request, "jobs:read");

  const detail = await getPublicJobDetail({
    jobSlug: slug,
    workspaceSlug: workspace.slug,
  });
  if (!detail) throw ApiError.notFound("Job not found or not open.");

  const applicationContext = await getPublicJobApplicationContext({
    jobSlug: slug,
    workspaceSlug: workspace.slug,
  });

  // The embed widget renders the apply form on the host's own page, so the
  // CAPTCHA challenge (when configured) must render there too. The site key is
  // public by design; the secret never leaves the server. `turnstileSiteKey`
  // is kept as an alias so older embedded widgets keep rendering.
  const [captcha, links, siteLocale] = await Promise.all([
    resolveCaptchaSiteKey(workspace.workspaceId),
    getPublicBoardLinks(workspace.slug),
    getCareerSiteLocale(workspace.slug),
  ]);
  const language = siteLocale ?? defaultLocale;

  return apiOk(
    {
      job: serializePublicJob(detail.job, links),
      applicationConfig: applicationContext?.applicationConfig ?? null,
      captchaProvider: captcha?.provider ?? null,
      captchaSiteKey: captcha?.siteKey ?? null,
      turnstileSiteKey: captcha?.provider === "turnstile" ? captcha.siteKey : null,
      // The career site's language, and the embed widget's text in it.
      language,
      ui: embedWidgetStrings(language),
    },
    { cors: true },
  );
}, { cors: true });

export function OPTIONS() {
  return corsPreflight();
}
