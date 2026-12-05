/**
 * A job's public text can come from two places: the rich description and the
 * structured content sections. Recruiters (and the demo seed) often write the
 * same parts in both, so the job page showed "What you'll do" twice. A section
 * whose heading the description already covers is left out.
 */

/** Headings that mean the same part of a job ad. */
const HEADING_GROUPS: Record<string, readonly string[]> = {
  responsibilities: [
    "what you will do",
    "responsibilities",
    "your responsibilities",
    "the role",
    "your role",
    "what the role involves",
  ],
  requirements: [
    "requirements",
    "what we are looking for",
    "what you bring",
    "who you are",
    "about you",
    "qualifications",
    "skills",
  ],
  benefits: [
    "benefits",
    "what we offer",
    "perks",
    "perks and benefits",
    "why join us",
  ],
};

const CONTRACTIONS: [RegExp, string][] = [
  [/\byou'll\b/g, "you will"],
  [/\bwe're\b/g, "we are"],
  [/\byou're\b/g, "you are"],
  [/\bwe'll\b/g, "we will"],
];

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;|&rsquo;/g, "'")
    .replace(/&nbsp;/g, " ");
}

/** Comparable key for a heading: lower case, contractions expanded, synonyms grouped. */
export function headingKey(heading: string): string {
  let text = decodeEntities(heading).toLowerCase().replace(/[’‘`]/g, "'");
  for (const [pattern, replacement] of CONTRACTIONS) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  for (const [group, phrases] of Object.entries(HEADING_GROUPS)) {
    if (phrases.includes(text)) return group;
  }
  return text;
}

/** Headings written inside a rich description: h1–h6 and paragraphs that are only bold text. */
export function descriptionHeadingKeys(description: string): Set<string> {
  const keys = new Set<string>();
  const strip = (html: string) => html.replace(/<[^>]*>/g, "");
  for (const match of description.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi)) {
    keys.add(headingKey(strip(match[1] ?? "")));
  }
  for (const match of description.matchAll(
    /<p[^>]*>\s*<(?:strong|b)>([\s\S]*?)<\/(?:strong|b)>\s*:?\s*<\/p>/gi,
  )) {
    keys.add(headingKey(strip(match[1] ?? "")));
  }
  keys.delete("");
  return keys;
}

/** The sections to render after the description, without the parts it already covers. */
export function sectionsNotInDescription<T extends { title?: string | null }>(
  description: string,
  sections: readonly T[],
): T[] {
  const covered = descriptionHeadingKeys(description);
  if (covered.size === 0) return [...sections];
  return sections.filter((section) => !section.title || !covered.has(headingKey(section.title)));
}
