import sanitizeHtml from "sanitize-html";

import { parseJobContentSections } from "@/features/jobs/config";

import { descriptionHeadingKeys, sectionsNotInDescription } from "./job/job-content";

/**
 * The text of a job as one small HTML document, for places that read it outside
 * the career page (structured data, the job feed). It holds what the page shows,
 * in the same order, and nothing else.
 */

export type JobHeadings = { requirements: string; benefits: string };

type JobText = {
  description: string;
  requirements?: string | null;
  benefits?: string | null;
  contentSections?: unknown;
};

/** Characters XML 1.0 cannot carry, lone surrogates included. */
export function stripControlCharacters(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").toWellFormed().replace(/\uFFFD/g, "");
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function block(content: string): string {
  if (content.trimStart().startsWith("<")) {
    return sanitizeHtml(content, {
      allowedTags: ["p", "br", "ul", "ol", "li", "h2", "h3", "h4", "h5", "h6", "strong", "b", "em", "i"],
      allowedAttributes: {},
      // Dropping these outright would run their words together.
      transformTags: { div: "p", h1: "h2" },
    }).trim();
  }
  return content
    .trim()
    .split(/\n\s*\n/)
    .filter((paragraph) => paragraph.trim())
    .map((paragraph) => `<p>${escapeText(paragraph.trim()).replace(/\r?\n/g, "<br />")}</p>`)
    .join("");
}

const hasText = (html: string) => html.replace(/<[^>]*>/g, "").trim().length > 0;

/** Null when the job has no words to publish. */
export function publicJobHtml(job: JobText, headings: JobHeadings): string | null {
  const all = parseJobContentSections(job.contentSections);
  const covered = descriptionHeadingKeys(job.description);
  const sections = all.length
    ? sectionsNotInDescription(job.description, all)
    : [
        { title: headings.requirements, body: covered.has("requirements") ? "" : (job.requirements ?? "") },
        { title: headings.benefits, body: covered.has("benefits") ? "" : (job.benefits ?? "") },
      ].filter((section) => section.body.trim());

  const parts = [block(job.description)];
  for (const section of sections) {
    if (section.title) parts.push(`<h2>${escapeText(section.title)}</h2>`);
    parts.push(block(section.body));
  }
  const html = stripControlCharacters(parts.join(""));
  return hasText(html) ? html : null;
}
