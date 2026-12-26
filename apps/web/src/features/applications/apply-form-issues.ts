/**
 * What still stops an application from being sent, in the order the candidate
 * sees it on the page. The form focuses the first one and lists them all next
 * to the submit button.
 */
export type ApplyFormIssue = {
  /** Form control to focus: a `name`, or the `id` of the file and consent inputs. */
  target: string;
  /** Which label the summary shows: a known field, or the text of a question. */
  field: string;
  message: string;
};

type Errors = Partial<Record<string, string[]>>;

export const RESUME_INPUT_ID = "resumeFile";
export const PHOTO_INPUT_ID = "photoFile";
export const CONSENT_INPUT_ID = "applicationConsent";

const PERSONAL_FIELDS = [
  "firstName",
  "lastName",
  "email",
  "photoUrl",
  "phone",
  "address",
  "headline",
] as const;
const LINK_FIELDS = ["linkedinUrl", "githubUrl", "websiteUrl"] as const;

const FOCUS_TARGETS: Record<string, string> = {
  photoUrl: PHOTO_INPUT_ID,
  educationEntries: "education-add-button",
  experienceEntries: "experience-add-button",
};

export function collectApplyFormIssues(input: {
  /** The flat templates show links after the profile; the others, before it. */
  linksAfterProfile: boolean;
  questionIds: readonly string[];
  resumeError: string | null;
  fieldErrors: Errors;
  educationErrors: Record<string, Errors>;
  experienceErrors: Record<string, Errors>;
  questionErrors: Errors;
  selfIdErrors: Errors;
  consentError: string | null;
}): ApplyFormIssue[] {
  const issues: ApplyFormIssue[] = [];
  const add = (target: string, field: string, message: string | null | undefined) => {
    if (message) issues.push({ target, field, message });
  };
  const addField = (field: string) =>
    add(FOCUS_TARGETS[field] ?? field, field, input.fieldErrors[field]?.[0]);
  const addEntries = (
    prefix: "education" | "experience",
    entries: Record<string, Errors>,
  ) => {
    for (const [id, errors] of Object.entries(entries)) {
      for (const [field, messages] of Object.entries(errors)) {
        add(`${prefix}-${field}-${id}`, `${prefix}Entries`, messages?.[0]);
      }
    }
  };

  add(RESUME_INPUT_ID, "resume", input.resumeError);
  PERSONAL_FIELDS.forEach(addField);
  if (!input.linksAfterProfile) LINK_FIELDS.forEach(addField);
  addField("educationEntries");
  addEntries("education", input.educationErrors);
  addField("experienceEntries");
  addEntries("experience", input.experienceErrors);
  if (input.linksAfterProfile) LINK_FIELDS.forEach(addField);
  addField("coverLetter");
  for (const id of input.questionIds) add(id, id, input.questionErrors[id]?.[0]);
  for (const [field, messages] of Object.entries(input.selfIdErrors)) {
    add(field, "selfId", messages?.[0]);
  }
  add(CONSENT_INPUT_ID, "consent", input.consentError);

  return issues;
}
