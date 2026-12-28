/** How long after publishing the job page still asks what will be scored. */
const PROMPT_DAYS = 14;

export function shouldPromptForCriteria(input: {
  status: string;
  publishedAt: Date | null;
  /** A published version or a draft: somebody has already started. */
  hasCriteria: boolean;
  canEdit: boolean;
  now?: Date;
}): boolean {
  if (input.status !== "open" || input.hasCriteria || !input.canEdit || !input.publishedAt) return false;
  return (input.now ?? new Date()).getTime() - input.publishedAt.getTime() < PROMPT_DAYS * 86_400_000;
}
