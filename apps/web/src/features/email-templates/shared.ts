export type TemplateType =
  | "general"
  | "interview_invite"
  | "rejection"
  | "offer"
  | "screening"
  | "stage_change";

/** Template types that map 1:1 to a system auto-email trigger (can be "activated"). */
export const SYSTEM_TEMPLATE_TYPES = [
  "stage_change",
  "rejection",
  "offer",
  "interview_invite",
] as const satisfies readonly TemplateType[];

/** The same template written for another recipient language. */
export type EmailTemplateVariantItem = {
  locale: string;
  subject: string;
  body: string;
};

export type EmailTemplateItem = {
  id: string;
  name: string;
  type: TemplateType;
  subject: string;
  body: string;
  isActive: boolean;
  updatedAt: string;
  /** Other-language versions. A candidate whose email language has one receives it; everyone else receives the template itself. */
  variants: EmailTemplateVariantItem[];
};

/** A saved earlier state of a template or one of its variants. */
export type EmailTemplateVersionItem = {
  id: string;
  /** Null for the template's own content, a language code for a variant. */
  locale: string | null;
  name: string;
  subject: string;
  body: string;
  savedAt: string;
  savedByName: string | null;
};
