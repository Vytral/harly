import { DRAFT_TEXT_FIELDS, type DraftTextField } from "./drafts/content";
import type { ResumeAutofillFields } from "./resume-autofill";

export type ResumeReviewData = {
  readBy: "ai" | "rules";
  /** Only fields the person left empty: what they typed is never replaced. */
  proposals: { field: DraftTextField; value: string }[];
  /** Read differently from what the person typed, which stays. */
  kept: DraftTextField[];
  skills: string[];
  experienceYears?: number;
};

export function reviewResume(
  extracted: ResumeAutofillFields,
  readBy: "ai" | "rules",
  current: Record<DraftTextField, string>,
  shown: (field: DraftTextField) => boolean,
): ResumeReviewData {
  const read: Partial<Record<DraftTextField, string>> = {
    ...extracted,
    address: extracted.location,
  };
  const proposals: ResumeReviewData["proposals"] = [];
  const kept: DraftTextField[] = [];
  for (const field of DRAFT_TEXT_FIELDS) {
    const value = read[field]?.trim();
    if (!value || !shown(field)) continue;
    const typed = current[field].trim();
    if (!typed) proposals.push({ field, value });
    else if (typed.toLowerCase() !== value.toLowerCase()) kept.push(field);
  }
  return {
    readBy,
    proposals,
    kept,
    skills: extracted.skills ?? [],
    experienceYears: extracted.experienceYears,
  };
}

/** The review as of now: a field typed into since the file was read is no longer proposed. */
export function stillEmpty(
  review: ResumeReviewData,
  current: Record<DraftTextField, string>,
): ResumeReviewData {
  const typed = review.proposals.filter((p) => current[p.field].trim()).map((p) => p.field);
  return typed.length === 0
    ? review
    : {
        ...review,
        proposals: review.proposals.filter((p) => !typed.includes(p.field)),
        kept: [...review.kept, ...typed],
      };
}

export const hasSomethingToReview = (review: ResumeReviewData) =>
  review.proposals.length > 0 || review.skills.length > 0 || review.experienceYears !== undefined;
