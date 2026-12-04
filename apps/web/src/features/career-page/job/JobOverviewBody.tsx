import { getTranslations } from "next-intl/server";

import {
  parseJobContentSections,
  parseOfficePhotos,
} from "@/features/jobs/config";
import {
  descriptionHeadingKeys,
  sectionsNotInDescription,
} from "@/features/career-page/job/job-content";
import { ThirdPartyEmbed } from "@/components/ThirdPartyEmbed";
import { RichBody } from "@/features/career-page/RichBody";
import { CareerProcess } from "@/features/career-page/CareerProcess";
import type { CareerPageConfig } from "@/features/career-page/config";
import type { ResolvedNotice } from "@/features/compliance/config";
import { HiringNotices } from "@/features/compliance/HiringNotices";

type JobLike = {
  description: string;
  requirements?: string | null;
  benefits?: string | null;
  contentSections?: unknown;
  officePhotos?: unknown;
  officeAddress?: string | null;
};

function JobContent({ content }: { content: string }) {
  if (content.trimStart().startsWith("<")) {
    return (
      <RichBody
        html={content}
        className="prose-job mt-3 max-w-none dark:prose-invert prose-headings:font-semibold prose-a:text-[--career-accent] prose-a:no-underline hover:prose-a:underline"
      />
    );
  }
  return <p className="mt-3 whitespace-pre-line">{content}</p>;
}

function Heading({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
      {children}
    </h2>
  );
}

/**
 * Template-agnostic job overview content (description, custom sections,
 * requirements/benefits, office). Keywords are for matching and scoring
 * applicants and are not shown. Theme-aware so it reads correctly
 * inside any career template and in dark mode. The surrounding chrome (header,
 * meta column, tabs) is supplied by the per-template shell.
 */
export async function JobOverviewBody({
  job,
  process,
  accent,
  rounded,
  notices = [],
}: {
  job: JobLike;
  /** Optional "How we hire" block from the career-page config. Rendered after
   *  the role content when enabled and it has titled steps. */
  process?: CareerPageConfig["process"];
  /** Accent for the step numbers (theme accent ?? workspace primary). */
  accent?: string;
  rounded?: "soft" | "sharp";
  /** Hiring notices placed on the job page (equal opportunity, pay, AI). */
  notices?: ResolvedNotice[];
}) {
  const t = await getTranslations("features.careerPage.jobOverviewBody");
  const allSections = parseJobContentSections(job.contentSections);
  // Parts the description already covers are not repeated as sections.
  const sections = sectionsNotInDescription(job.description, allSections);
  const covered = descriptionHeadingKeys(job.description);
  const officePhotos = parseOfficePhotos(job.officePhotos);
  const mapSrc = job.officeAddress
    ? `https://maps.google.com/maps?q=${encodeURIComponent(job.officeAddress)}&z=14&output=embed`
    : null;

  // A draft may have no description yet (sections-only or title-only).
  const hasDescription =
    job.description.replace(/<[^>]*>/g, "").trim().length > 0;

  return (
    <article className="space-y-10 text-base leading-7 text-zinc-600 dark:text-zinc-300">
      {hasDescription ? (
        <section data-preview-section="description">
          <Heading>{t("aboutRole")}</Heading>
          <JobContent content={job.description} />
        </section>
      ) : null}

      {allSections.length > 0 ? (
        sections.map((section) => (
          <section key={section.id} data-preview-section={`section:${section.id}`}>
            {section.title ? <Heading>{section.title}</Heading> : null}
            <JobContent content={section.body} />
          </section>
        ))
      ) : (
        <>
          {job.requirements && !covered.has("requirements") ? (
            <section>
              <Heading>{t("requirements")}</Heading>
              <JobContent content={job.requirements} />
            </section>
          ) : null}
          {job.benefits && !covered.has("benefits") ? (
            <section>
              <Heading>{t("benefits")}</Heading>
              <JobContent content={job.benefits} />
            </section>
          ) : null}
        </>
      )}

      {mapSrc || officePhotos.length > 0 ? (
        <section data-preview-section="office">
          <Heading>{t("office")}</Heading>
          {job.officeAddress ? (
            <p className="mt-2 text-zinc-600 dark:text-zinc-400">{job.officeAddress}</p>
          ) : null}
          {mapSrc ? (
            <ThirdPartyEmbed
              src={mapSrc}
              title={t("officeLocation")}
              className="mt-3 h-64 w-full rounded-lg border border-zinc-200 dark:border-zinc-800"
            />
          ) : null}
          {officePhotos.length > 0 ? (
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {officePhotos.map((url) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  key={url}
                  src={url}
                  alt={t("officeAlt")}
                  className="aspect-video w-full rounded-lg border border-zinc-200 object-cover dark:border-zinc-800"
                />
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      {process && accent ? (
        <section>
          <CareerProcess
            process={process}
            accent={accent}
            rounded={rounded}
            title={process.title || t("howWeHire")}
            headingLevel={2}
            compact
          />
        </section>
      ) : null}

      {notices.length > 0 ? (
        <HiringNotices notices={notices} className="border-t border-hairline pt-8" />
      ) : null}
    </article>
  );
}
