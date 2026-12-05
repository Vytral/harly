/**
 * Which stored file an interview brief reads as the candidate's resume. Pure so
 * it is tested without storage: the latest file is not always a resume (a cover
 * letter, a portfolio zip or a photo can be newer).
 */

export type BriefFileCandidate = {
  fileName: string;
  fileUrl: string;
  parsedAt: Date | null;
};

const READABLE_EXTENSIONS = /\.(pdf|docx?|rtf|txt|odt)$/i;
const NOT_A_RESUME = /(cover|letter|portfolio|certificate|diploma|photo)/i;

/** Files arrive newest first. A parsed resume wins; otherwise the newest readable document that is not obviously something else. */
export function pickResumeFile<T extends BriefFileCandidate>(
  files: readonly T[],
): T | null {
  const parsed = files.find((file) => file.parsedAt !== null);
  if (parsed) return parsed;
  return (
    files.find(
      (file) =>
        READABLE_EXTENSIONS.test(file.fileName) && !NOT_A_RESUME.test(file.fileName),
    ) ?? null
  );
}
