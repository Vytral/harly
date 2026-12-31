"use client";

import {
  useActionState,
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  useTransition,
} from "react";
import {
  Check,
  Globe,
  MapPin,
  Paperclip,
  Plus,
  Send,
  UploadCloud,
  Upload,
} from "lucide-react";
import Link from "next/link";
import {
  collectApplyFormIssues,
  CONSENT_INPUT_ID,
  PHOTO_INPUT_ID,
  RESUME_INPUT_ID,
} from "@/features/applications/apply-form-issues";
import { startResumeSelection } from "@/features/applications/resume-selection";
import { resolveApplicationConsentText } from "@/features/applications/consent";
import {
  DRAFT_TEXT_FIELDS,
  describeForm,
  draftableAnswers,
  formVersion,
  type DraftContent,
  type DraftTextField,
} from "@/features/applications/drafts/content";
import { DraftNotices } from "@/features/applications/drafts/DraftNotices";
import { SaveForLater } from "@/features/applications/drafts/SaveForLater";
import { useApplicationDraft } from "@/features/applications/drafts/useApplicationDraft";
import { RequiredFooter } from "@/features/applications/RequiredFooter";
import { SwitchRow } from "@/features/applications/SwitchRow";
import { ResumeReview, type AcceptedResume } from "@/features/applications/ResumeReview";
import {
  hasSomethingToReview,
  reviewResume,
  stillEmpty,
  type ResumeReviewData,
} from "@/features/applications/resume-review";
import { useTranslations } from "next-intl";

import {
  parseResumeAction,
  submitApplicationAction,
  type ApplyJobActionState,
} from "@/features/applications/actions";
import {
  ProfileNotice,
  ProfileResume,
  SaveToProfile,
} from "@/features/applications/PortalProfileReuse";
import { submitPortalApplicationAction } from "@/features/portal/apply-actions";
import type { ApplyProfile } from "@/features/portal/apply";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import {
  hasAnyProfileLink,
  hasRequiredProfileLink,
  isFieldEnabled,
  isFieldRequired,
  type JobApplicationConfig,
  type JobApplicationQuestion,
} from "@/features/jobs/config";
import type {
  ApplicationFormValues,
  CandidateEducationEntryInput,
  CandidateExperienceEntryInput,
} from "@/lib/validations/applications";
import { cn, formatFileSize, randomId } from "@/lib/utils";
import {
  getImageFileValidationError,
  getResumeFileValidationError,
  resolveResumeContentType,
} from "@/lib/storage-validation";
import {
  parseStoragePresignResponse,
  type StoragePresignResponse,
} from "@/lib/storage-presign-response";
import { PhoneInput } from "@/components/ui/PhoneInput";
import { Button } from "@/components/ui/button";
import { CaptchaWidget } from "@/components/CaptchaWidget";
import { HoneypotField } from "@/components/HoneypotField";
import type { CaptchaProvider } from "@/lib/captcha";
import { HiringNotices } from "@/features/compliance/HiringNotices";
import type { ResolvedNotice } from "@/features/compliance/config";
import type { AccommodationContact } from "@/features/compliance/accommodation-contact";
import {
  parseSelfIdAnswers,
  SELF_ID_CONSENT_FIELD,
  type SelfIdForm,
} from "@/features/compliance/self-id-form";
import { SelfIdentificationFields } from "@/features/applications/SelfIdentificationFields";
import { AttributionFields } from "@/features/applications/AttributionFields";

/** The hidden inputs the CAPTCHA vendors add to the form. */
const CAPTCHA_FIELDS = ["cf-turnstile-response", "g-recaptcha-response", "h-captcha-response"];

class ConnectionLost extends Error {}

/** `fetch` reports no upload progress, and ten megabytes on a phone take a while. */
function putFile(
  url: string,
  contentType: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.setRequestHeader("Content-Type", contentType);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    request.onload = () => resolve(request.status >= 200 && request.status < 300);
    request.onerror = () => reject(new ConnectionLost());
    request.send(file);
  });
}

const initialState: ApplyJobActionState = {
  status: "idle",
};

/** Apply-form presentation variant. Driven by the active career template so the
 * "ashby" and "join" templates share the flat, sectioned layout (join swaps in
 * its own minimal resume uploader), while every other template keeps its
 * existing card-based form unchanged. */
type ApplyFormVariant = "ashby" | "join" | "playful" | "default";

type ApplyFormProps = {
  /** A signed-in candidate: the form starts with their profile and submits as them. */
  portal?: ApplyProfile & { jobId: string };
  /** An AI provider reads resumes to fill in the form, unless the person says not to. */
  aiResumeReading?: boolean;
  /** The workspace can email the link of a saved draft. */
  draftEmailEnabled?: boolean;
  jobSlug: string;
  workspaceSlug?: string;
  showPortalOnSuccess?: boolean;
  applicationConfig: JobApplicationConfig;
  variant?: ApplyFormVariant;
  /** Resolved server-side (workspace key → env fallback). Null hides the widget. */
  captchaProvider?: CaptchaProvider | null;
  captchaSiteKey?: string | null;
  /** Legal settings from workspace. When legalConfigured is true, consent checkbox is shown. */
  legalConfigured?: boolean;
  consentCheckboxText?: string | null;
  legalPages?: Record<string, string> | null;
  /** Prefix for the workspace-scoped published legal pages. */
  legalBasePath?: string;
  /** ISO country of the job, used as the phone field's starting country. */
  phoneCountry?: string | null;
  /** Company name used in the voluntary self-identification wording. */
  companyName?: string;
  /** Voluntary self-identification questions, when the job asks them. */
  selfIdForm?: SelfIdForm | null;
  /** Hiring notices placed on the application form. */
  notices?: ResolvedNotice[];
  /** Shown with the accommodation notice. */
  accommodationContact?: AccommodationContact | null;
};

type TextField =
  | "firstName"
  | "lastName"
  | "email"
  | "phone"
  | "address"
  | "headline"
  | "photoUrl"
  | "linkedinUrl"
  | "githubUrl"
  | "websiteUrl";

const initialFields: Record<TextField, string> = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  address: "",
  headline: "",
  photoUrl: "",
  linkedinUrl: "",
  githubUrl: "",
  websiteUrl: "",
};

type UploadedResume = StoragePresignResponse & {
  fileName: string;
  fileType: string;
  fileSize: number;
};

type UploadedImage = StoragePresignResponse & {
  fileName: string;
  fileType: string;
  fileSize: number;
};

type DetectedSummary = {
  skills: string[];
  experienceYears?: number;
  education?: string;
};

type EducationEntry = CandidateEducationEntryInput;
type ExperienceEntry = CandidateExperienceEntryInput;
type EntryFieldErrors = Record<string, Partial<Record<string, string[]>>>;

function createEducationEntry(): EducationEntry {
  return {
    id: randomId(),
    school: "",
    degree: undefined,
    field: undefined,
    startDate: undefined,
    endDate: undefined,
    description: undefined,
  };
}

function createExperienceEntry(): ExperienceEntry {
  return {
    id: randomId(),
    company: "",
    title: "",
    startDate: undefined,
    endDate: undefined,
    current: false,
    location: undefined,
    description: undefined,
  };
}

/** Accent span used inside drop-zone prompts. */
function dropAccent(
  chunks: React.ReactNode,
  weight: "font-medium" | "font-semibold",
) {
  return (
    <span className={weight} style={{ color: "var(--board-primary)" }}>
      {chunks}
    </span>
  );
}

function FieldError({ errors }: { errors: string[] | undefined }) {
  if (!errors?.length) {
    return null;
  }

  return <p className="mt-1.5 text-xs font-medium text-red-600">{errors[0]}</p>;
}

function fieldErrorsFor(
  state: ApplyJobActionState,
  field: keyof ApplicationFormValues,
) {
  return state.fieldErrors?.[field];
}

function questionErrorsFor(state: ApplyJobActionState, field: string) {
  return state.questionErrors?.[field];
}

function mergeErrors(
  serverErrors: string[] | undefined,
  clientErrors: string[] | undefined,
) {
  return clientErrors?.length ? clientErrors : serverErrors;
}

function validateUrl(
  value: string,
  t: ReturnType<typeof useTranslations>,
): string | null {
  const trimmed = value.trim();

  if (!trimmed) {
    return null;
  }

  try {
    return new URL(withScheme(trimmed)).protocol === "https:"
      ? null
      : t("errors.urlNotHttps");
  } catch {
    return t("errors.invalidUrl");
  }
}

/** What is sent for a link typed the way the placeholders show it, "example.com". */
function withScheme(value: string): string {
  const trimmed = value.trim();
  return !trimmed || /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** A select question whose options are exactly Yes/No renders as a segmented
 * toggle (Ashby variant) instead of a native dropdown. */
function isYesNoQuestion(question: JobApplicationQuestion): boolean {
  if (
    question.type !== "select" ||
    !question.options ||
    question.options.length !== 2
  ) {
    return false;
  }
  const lower = question.options.map((option) => option.trim().toLowerCase());
  return lower.includes("yes") && lower.includes("no");
}

const inputClass =
  "h-10 w-full rounded-md border border-zinc-200 bg-white px-3 text-base sm:text-sm text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-100 dark:focus:ring-zinc-100/15";

const textareaClass =
  "w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-base sm:text-sm text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-100 dark:focus:ring-zinc-100/15";

// Ashby variant fields: taller, softer radius, accent-tinted focus ring so the
// form picks up each workspace's --board-primary instead of a fixed blue.
const inputClassAshby =
  "h-11 w-full rounded-lg border border-zinc-200 bg-white px-3.5 text-base sm:text-sm text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-[color:var(--board-primary)] focus:ring-2 focus:ring-[color:var(--board-primary)]/15 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500";

const textareaClassAshby =
  "w-full rounded-lg border border-zinc-200 bg-white px-3.5 py-2.5 text-base sm:text-sm text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-[color:var(--board-primary)] focus:ring-2 focus:ring-[color:var(--board-primary)]/15 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500";

const labelClass = "text-sm font-medium text-zinc-800 dark:text-zinc-200";
const requiredMarkClass = "text-red-500";
const hintClass =
  "mt-1.5 text-xs text-zinc-500 leading-relaxed dark:text-zinc-400";
const inputIconClass = "pl-9";

// Staggered entrance, matching the career templates' `reveal` pattern.
const reveal =
  "duration-500 animate-in fade-in slide-in-from-bottom-3 fill-mode-backwards motion-reduce:animate-none";

// Inline SVG icon components (brand icons from better-icons / Iconify)
function LinkedInIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
    >
      <path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.32 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93zM6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37z" />
    </svg>
  );
}

function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
    >
      <path d="M12 2A10 10 0 0 0 2 12c0 4.42 2.87 8.17 6.84 9.5c.5.08.66-.23.66-.5v-1.69c-2.77.6-3.36-1.34-3.36-1.34c-.46-1.16-1.11-1.47-1.11-1.47c-.91-.62.07-.6.07-.6c1 .07 1.53 1.03 1.53 1.03c.87 1.52 2.34 1.07 2.91.83c.09-.65.35-1.09.63-1.34c-2.22-.25-4.55-1.11-4.55-4.92c0-1.11.38-2 1.03-2.71c-.1-.25-.45-1.29.1-2.64c0 0 .84-.27 2.75 1.02c.79-.22 1.65-.33 2.5-.33s1.71.11 2.5.33c1.91-1.29 2.75-1.02 2.75-1.02c.55 1.35.2 2.39.1 2.64c.65.71 1.03 1.6 1.03 2.71c0 3.82-2.34 4.66-4.57 4.91c.36.31.69.92.69 1.85V21c0 .27.16.59.67.5C19.14 20.16 22 16.42 22 12A10 10 0 0 0 12 2" />
    </svg>
  );
}

function TrashIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      className={className}
    >
      <path
        fill="currentColor"
        fillOpacity="0.16"
        d="M8 21h8a2 2 0 0 0 2-2V7H6v12a2 2 0 0 0 2 2"
      />
      <path
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        d="M14 11v6m-4-6v6M6 7v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7M4 7h16M7 7l2-4h6l2 4"
      />
    </svg>
  );
}

function InputIcon({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400 ${className ?? ""}`}
    >
      {children}
    </span>
  );
}

/** Label with required marker. The Ashby variant pins the asterisk as a suffix
 * (`Name*`); every other template keeps the prefix (`* Name`). */
function FieldLabel({
  children,
  required,
  ashby,
}: {
  children: React.ReactNode;
  required?: boolean;
  ashby?: boolean;
}) {
  const cls = ashby
    ? "text-sm font-semibold text-zinc-800 dark:text-zinc-200"
    : labelClass;
  if (ashby) {
    return (
      <span className={cls}>
        {children}
        {required ? <span className={requiredMarkClass}>*</span> : null}
      </span>
    );
  }
  return (
    <span className={cls}>
      {required ? <span className={requiredMarkClass}>*</span> : null}{" "}
      {children}
    </span>
  );
}

/** Yes/No segmented control (Ashby variant). Writes the chosen string into a
 * hidden input so the existing FormData submission path is untouched. */
function YesNoToggle({
  name,
  value,
  onChange,
}: {
  name: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const t = useTranslations("features.applications.applyForm");
  return (
    <div
      className={cn(
        "mt-2 inline-flex p-1",
        "rounded-lg border border-zinc-200 dark:border-zinc-700",
      )}
    >
      <input type="hidden" name={name} value={value} />
      {["Yes", "No"].map((option) => {
        const active = value === option;
        return (
          <button
            key={option}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(active ? "" : option)}
            className={cn(
              "min-w-[76px] px-4 py-1.5 text-sm font-medium transition-transform duration-150 active:scale-[0.97]",
              "rounded-md",
              active
                ? "text-[var(--board-primary-contrast)] shadow-sm"
                : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100",
            )}
            style={
              active ? { backgroundColor: "var(--board-primary)" } : undefined
            }
          >
            {option === "Yes" ? t("yesNo.yes") : t("yesNo.no")}
          </button>
        );
      })}
    </div>
  );
}

// Card surface shared by every section of the form. Theme-aware so the form
// reads correctly inside any career template (incl. dark mode).
const cardClass =
  "rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60";

function ConsentCheckbox({
  checked,
  onCheckedChange,
  onErrorClear,
  consentText,
  privacyPolicyUrl,
  error,
}: {
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
  onErrorClear: () => void;
  consentText: string;
  privacyPolicyUrl: string | null;
  error: string | null;
}) {
  return (
    <div className="-mt-2 space-y-2">
      <label className="flex cursor-pointer items-start gap-3">
        <input
          id={CONSENT_INPUT_ID}
          type="checkbox"
          checked={checked}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${CONSENT_INPUT_ID}-error` : undefined}
          onChange={(e) => {
            onCheckedChange(e.target.checked);
            onErrorClear();
          }}
          className="mt-1 size-4 rounded border-zinc-300 text-[var(--board-primary)] focus:ring-[var(--board-primary)]"
        />
        <span className="text-sm text-zinc-600 dark:text-zinc-400">
          <span className="text-red-500">*</span>{" "}
          {privacyPolicyUrl ? (
            <a
              href={privacyPolicyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium underline underline-offset-2 decoration-zinc-300 hover:decoration-zinc-500 dark:decoration-zinc-600 dark:hover:decoration-zinc-400"
            >
              {consentText}
            </a>
          ) : (
            consentText
          )}
        </span>
      </label>
      {error ? <p id={`${CONSENT_INPUT_ID}-error`} className="text-sm text-red-500">{error}</p> : null}
    </div>
  );
}

function entryErrorFor(errors: EntryFieldErrors, id: string, field: string) {
  return errors[id]?.[field];
}

// ---------------------------------------------------------------------------
// Form state reducer , unifies fields + answers + client-side validation
// errors so a single dispatch replaces three separate setState calls and
// prevents cascading re-renders on every keystroke.
// ---------------------------------------------------------------------------
type FormState = {
  fields: Record<TextField, string>;
  answers: Record<string, string>;
  educationEntries: EducationEntry[];
  experienceEntries: ExperienceEntry[];
  fieldErrors: Partial<Record<keyof ApplicationFormValues, string[]>>;
  questionErrors: Record<string, string[]>;
  educationErrors: EntryFieldErrors;
  experienceErrors: EntryFieldErrors;
};

type FormAction =
  | { type: "SET_FIELD"; field: TextField; value: string }
  | { type: "SET_ANSWER"; id: string; value: string }
  | { type: "ADD_EDUCATION_ENTRY" }
  | {
      type: "UPDATE_EDUCATION_ENTRY";
      id: string;
      field: keyof EducationEntry;
      value: string | boolean | undefined;
    }
  | { type: "REMOVE_EDUCATION_ENTRY"; id: string }
  | { type: "ADD_EXPERIENCE_ENTRY" }
  | {
      type: "UPDATE_EXPERIENCE_ENTRY";
      id: string;
      field: keyof ExperienceEntry;
      value: string | boolean | undefined;
    }
  | { type: "REMOVE_EXPERIENCE_ENTRY"; id: string }
  | { type: "CLEAR_PERSONAL"; keepEmail: boolean }
  | {
      type: "SET_FIELD_ERRORS";
      errors: Partial<Record<keyof ApplicationFormValues, string[]>>;
    }
  | { type: "SET_QUESTION_ERRORS"; errors: Record<string, string[]> }
  | { type: "SET_EDUCATION_ERRORS"; errors: EntryFieldErrors }
  | { type: "SET_EXPERIENCE_ERRORS"; errors: EntryFieldErrors }
  | { type: "CLEAR_FIELD_ERROR"; field: keyof ApplicationFormValues }
  | { type: "CLEAR_QUESTION_ERROR"; id: string }
  | {
      type: "APPLY_AUTOFILL";
      extracted: Partial<Record<TextField, string>>;
      educationEntries?: EducationEntry[];
      experienceEntries?: ExperienceEntry[];
    }
  | { type: "CLEAR_FIELDS"; fields: readonly TextField[] }
  | { type: "RESTORE"; content: DraftContent; initial: FormState };

const initialFormState: FormState = {
  fields: initialFields,
  answers: {},
  educationEntries: [],
  experienceEntries: [],
  fieldErrors: {},
  questionErrors: {},
  educationErrors: {},
  experienceErrors: {},
};

function initialStateFor(portal: ApplyProfile | undefined): FormState {
  if (!portal) return initialFormState;
  return {
    ...initialFormState,
    fields: { ...initialFields, ...portal.fields },
    educationEntries: portal.education,
    experienceEntries: portal.experience,
  };
}

function withoutFieldError(
  errors: FormState["fieldErrors"],
  field: keyof ApplicationFormValues,
) {
  if (!(field in errors)) return errors;
  const next = { ...errors };
  delete next[field];
  return next;
}

function formReducer(state: FormState, action: FormAction): FormState {
  switch (action.type) {
    case "SET_FIELD":
      return {
        ...state,
        fields: { ...state.fields, [action.field]: action.value },
        fieldErrors: (() => {
          if (!(action.field in state.fieldErrors)) return state.fieldErrors;
          const next = { ...state.fieldErrors };
          delete next[action.field];
          return next;
        })(),
      };
    case "SET_ANSWER":
      return {
        ...state,
        answers: { ...state.answers, [action.id]: action.value },
        questionErrors: (() => {
          if (!(action.id in state.questionErrors)) return state.questionErrors;
          const next = { ...state.questionErrors };
          delete next[action.id];
          return next;
        })(),
      };
    case "ADD_EDUCATION_ENTRY":
      return {
        ...state,
        fieldErrors: withoutFieldError(state.fieldErrors, "educationEntries"),
        educationEntries: [...state.educationEntries, createEducationEntry()],
      };
    case "UPDATE_EDUCATION_ENTRY":
      return {
        ...state,
        educationEntries: state.educationEntries.map((entry) =>
          entry.id === action.id
            ? {
                ...entry,
                [action.field]:
                  typeof action.value === "string" && action.value === ""
                    ? undefined
                    : action.value,
              }
            : entry,
        ),
        educationErrors: (() => {
          const next = { ...state.educationErrors };
          if (next[action.id]) {
            delete next[action.id][
              action.field as Extract<keyof EducationEntry, string>
            ];
            if (Object.keys(next[action.id]).length === 0) {
              delete next[action.id];
            }
          }
          return next;
        })(),
      };
    case "REMOVE_EDUCATION_ENTRY": {
      const nextErrors = { ...state.educationErrors };
      delete nextErrors[action.id];
      return {
        ...state,
        educationEntries: state.educationEntries.filter(
          (entry) => entry.id !== action.id,
        ),
        educationErrors: nextErrors,
      };
    }
    case "ADD_EXPERIENCE_ENTRY":
      return {
        ...state,
        fieldErrors: withoutFieldError(state.fieldErrors, "experienceEntries"),
        experienceEntries: [
          ...state.experienceEntries,
          createExperienceEntry(),
        ],
      };
    case "UPDATE_EXPERIENCE_ENTRY":
      return {
        ...state,
        experienceEntries: state.experienceEntries.map((entry) =>
          entry.id === action.id
            ? {
                ...entry,
                [action.field]:
                  typeof action.value === "string" && action.value === ""
                    ? undefined
                    : action.value,
                ...(action.field === "current" && action.value === true
                  ? { endDate: undefined }
                  : {}),
              }
            : entry,
        ),
        experienceErrors: (() => {
          const next = { ...state.experienceErrors };
          if (next[action.id]) {
            delete next[action.id][
              action.field as Extract<keyof ExperienceEntry, string>
            ];
            if (Object.keys(next[action.id]).length === 0) {
              delete next[action.id];
            }
          }
          return next;
        })(),
      };
    case "REMOVE_EXPERIENCE_ENTRY": {
      const nextErrors = { ...state.experienceErrors };
      delete nextErrors[action.id];
      return {
        ...state,
        experienceEntries: state.experienceEntries.filter(
          (entry) => entry.id !== action.id,
        ),
        experienceErrors: nextErrors,
      };
    }
    case "CLEAR_PERSONAL":
      return {
        ...state,
        fields: {
          ...state.fields,
          firstName: "",
          lastName: "",
          email: action.keepEmail ? state.fields.email : "",
          phone: "",
          address: "",
          headline: "",
          photoUrl: "",
        },
      };
    case "SET_FIELD_ERRORS":
      return { ...state, fieldErrors: action.errors };
    case "SET_QUESTION_ERRORS":
      return { ...state, questionErrors: action.errors };
    case "SET_EDUCATION_ERRORS":
      return { ...state, educationErrors: action.errors };
    case "SET_EXPERIENCE_ERRORS":
      return { ...state, experienceErrors: action.errors };
    case "CLEAR_FIELD_ERROR": {
      const next = { ...state.fieldErrors };
      delete next[action.field];
      return { ...state, fieldErrors: next };
    }
    case "CLEAR_QUESTION_ERROR": {
      const next = { ...state.questionErrors };
      delete next[action.id];
      return { ...state, questionErrors: next };
    }
    case "APPLY_AUTOFILL": {
      const next = { ...state.fields };
      const fieldErrors = { ...state.fieldErrors };
      for (const [k, v] of Object.entries(action.extracted)) {
        const key = k as TextField;
        if (!next[key] && v) next[key] = v;
        if (next[key]) delete fieldErrors[key];
      }
      return { ...state, fields: next, fieldErrors };
    }
    case "CLEAR_FIELDS": {
      const next = { ...state.fields };
      for (const field of action.fields) next[field] = "";
      return { ...state, fields: next };
    }
    // A draft never replaces what has been typed since the page opened. What the
    // profile filled in gives way to it, the address of a signed-in person aside.
    case "RESTORE": {
      const { content, initial } = action;
      const fields = { ...state.fields };
      for (const field of DRAFT_TEXT_FIELDS) {
        if (field === "email" && initial.fields.email) continue;
        if (fields[field] === initial.fields[field]) fields[field] = content.fields[field] ?? "";
      }
      const answers = { ...content.answers };
      for (const [id, value] of Object.entries(state.answers)) if (value) answers[id] = value;
      return {
        ...state,
        fields,
        answers,
        educationEntries:
          state.educationEntries === initial.educationEntries
            ? content.education.map((entry) => ({ ...entry, school: entry.school ?? "" }))
            : state.educationEntries,
        experienceEntries:
          state.experienceEntries === initial.experienceEntries
            ? content.experience.map((entry) => ({
                ...entry,
                endDate: entry.endDate,
                company: entry.company ?? "",
                title: entry.title ?? "",
              }))
            : state.experienceEntries,
      };
    }
  }
}

export function ApplyForm({
  portal,
  jobSlug,
  workspaceSlug,
  showPortalOnSuccess = false,
  applicationConfig,
  variant = "default",
  captchaProvider = null,
  captchaSiteKey = null,
  legalConfigured = false,
  consentCheckboxText = null,
  legalPages = null,
  legalBasePath = "/legal",
  phoneCountry = null,
  companyName = "",
  selfIdForm = null,
  notices = [],
  accommodationContact = null,
  aiResumeReading = false,
  draftEmailEnabled = false,
}: ApplyFormProps) {
  const t = useTranslations("features.applications.applyForm");
  const tPortal = useTranslations("features.careerPage.careerEmpty");
  const tStorage = useTranslations("labels.storageValidation");
  const isAshby = variant === "ashby";
  const isJoin = variant === "join";
  const flatVariant = isAshby || isJoin;
  // Playful keeps the default layout but takes the career page's radius
  // tokens, so the form matches the rounded list and job pages around it.
  const isPlayful = variant === "playful";
  const input = flatVariant
    ? inputClassAshby
    : isPlayful
      ? cn(inputClass, "rounded-[var(--career-r-inner,12px)]")
      : inputClass;
  const textarea = flatVariant
    ? textareaClassAshby
    : isPlayful
      ? cn(textareaClass, "rounded-[var(--career-r-inner,12px)]")
      : textareaClass;
  const card = isPlayful ? cn(cardClass, "rounded-[var(--career-r-card,16px)]") : cardClass;
  const rInner = isPlayful ? "rounded-[var(--career-r-inner,12px)]" : "rounded-md";
  const rInnerLg = isPlayful ? "rounded-[var(--career-r-inner,12px)]" : "rounded-lg";
  const rBtn = isPlayful ? "rounded-[var(--career-r-btn,10px)]" : "rounded-md";
  const rBtnLg = isPlayful ? "rounded-[var(--career-r-btn,10px)]" : "rounded-lg";

  const action = portal
    ? submitPortalApplicationAction.bind(null, { jobId: portal.jobId })
    : submitApplicationAction.bind(null, { jobSlug, workspaceSlug });
  const [actionState, formAction, isActionPending] = useActionState(action, initialState);
  // With JavaScript the form calls the action itself, so that a lost connection
  // is an error on the page rather than the loss of the page.
  const [sendState, setSendState] = useState<ApplyJobActionState | null>(null);
  const state = sendState ?? actionState;
  const sending = useRef(false);
  // Each submission spends the CAPTCHA token, so the widget starts a new
  // challenge as soon as one is sent: a refused form can then be resubmitted.
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const [initial] = useState(() => initialStateFor(portal));
  const [form, dispatch] = useReducer(formReducer, initial);
  const {
    fields,
    answers,
    educationEntries,
    experienceEntries,
    fieldErrors: clientFieldErrors,
    questionErrors: clientQuestionErrors,
    educationErrors: clientEducationErrors,
    experienceErrors: clientExperienceErrors,
  } = form;
  const [showLinks, setShowLinks] = useState(() =>
    Boolean(initial.fields.linkedinUrl || initial.fields.githubUrl || initial.fields.websiteUrl),
  );
  const [skipProfileResume, setSkipProfileResume] = useState(false);
  const [saveToProfile, setSaveToProfile] = useState(false);
  const router = useRouter();
  const resumeSelection = useRef(0);
  const resumeBusy = useRef(false);
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [uploadedResume, setUploadedResume] = useState<UploadedResume | null>(
    null,
  );
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [uploadedPhoto, setUploadedPhoto] = useState<UploadedImage | null>(
    null,
  );
  const [detected, setDetected] = useState<DetectedSummary | null>(null);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [autofillMessage, setAutofillMessage] = useState<string | null>(null);
  const [isUploadingResume, setIsUploadingResume] = useState(false);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [consentGiven, setConsentGiven] = useState(false);
  const [selfIdErrors, setSelfIdErrors] = useState<Record<string, string[]>>({});
  const [consentError, setConsentError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isSubmittingForm, setIsSubmittingForm] = useState(false);
  const [isSending, startTransition] = useTransition();
  const isPending = isActionPending || isSending;
  const isSubmitting = isPending || isSubmittingForm || isUploadingResume;
  const tDraft = useTranslations("features.applications.drafts");
  const tProfile = useTranslations("features.applications.profileReuse");
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [withoutAi, setWithoutAi] = useState(false);
  const [review, setReview] = useState<ResumeReviewData | null>(null);
  const [fromResume, setFromResume] = useState<ReadonlySet<DraftTextField>>(new Set());
  const resolvedConsentText = resolveApplicationConsentText({
    legalConfigured,
    consentCheckboxText,
  });

  const showConsentCheckbox = legalConfigured;
  const privacyPolicyUrl = legalPages?.privacyPolicy
    ? `${legalBasePath}/privacy-policy`
    : null;
  const consentText =
    consentCheckboxText ||
    t("consent.defaultText");
  const showPhone = isFieldEnabled(applicationConfig.sections.personal.phone);
  const showAddress = isFieldEnabled(
    applicationConfig.sections.personal.address,
  );
  const showPhoto = isFieldEnabled(applicationConfig.sections.personal.photo);
  const showHeadline = isFieldEnabled(
    applicationConfig.sections.personal.headline,
  );
  const showResume = isFieldEnabled(applicationConfig.sections.profile.resume);
  const showEducation = isFieldEnabled(
    applicationConfig.sections.profile.education,
  );
  const showExperience = isFieldEnabled(
    applicationConfig.sections.profile.experience,
  );
  const showCoverLetter = isFieldEnabled(
    applicationConfig.sections.details.coverLetter,
  );

  const reusedResume = showResume && !resumeFile && !skipProfileResume ? (portal?.resume ?? null) : null;
  const reusedPhoto = Boolean(portal?.hasPhoto && showPhoto && !photoFile && !fields.photoUrl);

  const questionIds = applicationConfig.questions.map((question) => question.id);

  const draftContent: DraftContent = {
    fields: Object.fromEntries(
      DRAFT_TEXT_FIELDS.flatMap((field) => (fields[field] ? [[field, fields[field]]] : [])),
    ),
    answers: draftableAnswers(answers, applicationConfig.questions),
    education: educationEntries,
    experience: experienceEntries,
    resume: uploadedResume
      ? {
          key: uploadedResume.key,
          fileUrl: uploadedResume.fileUrl,
          fileName: uploadedResume.fileName,
          fileType: uploadedResume.fileType,
          fileSize: uploadedResume.fileSize,
        }
      : undefined,
    skills: detected?.skills.length ? detected.skills : undefined,
    experienceYears: detected?.experienceYears,
    fromResume: fromResume.size ? [...fromResume] : undefined,
    skipProfileResume: skipProfileResume || undefined,
    form: describeForm(applicationConfig, resolvedConsentText),
  };

  const restoreDraft = useCallback((content: DraftContent) => {
    dispatch({ type: "RESTORE", content, initial });
    if (content.skipProfileResume) setSkipProfileResume(true);
    const { resume } = content;
    if (resume) {
      // The file itself is on the server: a stand-in with what the form reads.
      setResumeFile(
        (current) =>
          current ?? ({ name: resume.fileName, size: resume.fileSize, type: resume.fileType } as File),
      );
      setUploadedResume((current) => current ?? { ...resume, uploadUrl: "" });
    }
    if (content.skills || content.experienceYears !== undefined) {
      setDetected(
        (current) =>
          current ?? { skills: content.skills ?? [], experienceYears: content.experienceYears },
      );
    }
    setFromResume(new Set(content.fromResume));
    const { linkedinUrl, githubUrl, websiteUrl } = content.fields;
    if (linkedinUrl || githubUrl || websiteUrl) setShowLinks(true);
  }, [initial, setShowLinks]);

  const draft = useApplicationDraft({
    jobSlug,
    workspaceSlug,
    config: applicationConfig,
    consentText: resolvedConsentText,
    content: draftContent,
    onRestore: restoreDraft,
    owner: portal?.candidateId,
  });
  // Recomputed on every render, so an item leaves the list once it is fixed.
  const issues = collectApplyFormIssues({
    linksAfterProfile: flatVariant,
    questionIds,
    resumeError,
    fieldErrors: clientFieldErrors,
    educationErrors: clientEducationErrors,
    experienceErrors: clientExperienceErrors,
    questionErrors: clientQuestionErrors,
    selfIdErrors,
    consentError,
  });

  function issueLabel(field: string): string {
    switch (field) {
      case "resume":
        return t("resume.heading");
      case "photoUrl":
        return t("photo.label");
      case "firstName":
      case "lastName":
      case "email":
      case "phone":
      case "address":
      case "headline":
        return t(`common.${field}`);
      case "linkedinUrl":
        return "LinkedIn";
      case "githubUrl":
        return "GitHub";
      case "websiteUrl":
        return t("links.website");
      case "educationEntries":
        return t("profile.education");
      case "experienceEntries":
        return t("profile.experience");
      case "coverLetter":
        return t("coverLetter.label");
      default:
        return (
          applicationConfig.questions.find((question) => question.id === field)
            ?.label ?? ""
        );
    }
  }

  // Next to the button: an error at the top of a long form is out of sight.
  const submitErrors =
    issues.length > 0 ? (
      <div
        role="alert"
        className="rounded-md border border-danger-rust/30 bg-danger-rust/10 px-4 py-3 text-sm text-danger-rust"
      >
        <p className="font-medium">
          {t("errors.summary", { count: issues.length })}
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {issues.map((issue) => {
            const label = issueLabel(issue.field);
            return (
              <li key={issue.target}>
                <button
                  type="button"
                  onClick={() => focusField(issue.target)}
                  className="text-left underline underline-offset-2"
                >
                  {label ? `${label}: ${issue.message}` : issue.message}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    ) : state.status === "error" && state.message && !isPending ? (
      <div
        role="alert"
        className="rounded-md border border-danger-rust/30 bg-danger-rust/10 px-4 py-3 text-sm font-medium text-danger-rust"
      >
        {state.message}
      </div>
    ) : null;

  function focusTargetForField(field: string | undefined) {
    if (!field) {
      return undefined;
    }
    if (field === "educationEntries") {
      return "education-add-button";
    }
    if (field === "experienceEntries") {
      return "experience-add-button";
    }
    if (field === "photoUrl") {
      return PHOTO_INPUT_ID;
    }
    if (field === "resumeUrl") {
      return RESUME_INPUT_ID;
    }
    return field;
  }

  function updateField(field: TextField, value: string) {
    dispatch({ type: "SET_FIELD", field, value });
    if (fromResume.has(field as DraftTextField)) {
      setFromResume(new Set([...fromResume].filter((name) => name !== field)));
    }
  }

  function fromResumeNote(field: DraftTextField) {
    return fromResume.has(field) ? (
      <span className="mt-1 inline-block rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
        {tDraft("review.chip")}
      </span>
    ) : null;
  }

  function updateAnswer(id: string, value: string) {
    dispatch({ type: "SET_ANSWER", id, value });
  }

  function addEducationEntry() {
    dispatch({ type: "ADD_EDUCATION_ENTRY" });
  }

  function updateEducationEntry(
    id: string,
    field: keyof EducationEntry,
    value: string | boolean | undefined,
  ) {
    dispatch({ type: "UPDATE_EDUCATION_ENTRY", id, field, value });
  }

  function removeEducationEntry(id: string) {
    dispatch({ type: "REMOVE_EDUCATION_ENTRY", id });
  }

  function addExperienceEntry() {
    dispatch({ type: "ADD_EXPERIENCE_ENTRY" });
  }

  function updateExperienceEntry(
    id: string,
    field: keyof ExperienceEntry,
    value: string | boolean | undefined,
  ) {
    dispatch({ type: "UPDATE_EXPERIENCE_ENTRY", id, field, value });
  }

  function removeExperienceEntry(id: string) {
    dispatch({ type: "REMOVE_EXPERIENCE_ENTRY", id });
  }

  function clearPersonalInfo() {
    dispatch({ type: "CLEAR_PERSONAL", keepEmail: Boolean(portal) });
  }

  function focusField(field: string) {
    const form = formRef.current;
    const named = form?.elements.namedItem(field);
    // Radio groups come back as a list; focus their first option.
    let element = named instanceof RadioNodeList ? named[0] : named;
    // The phone and Yes/No questions keep their value in a hidden input next to
    // the control the candidate uses.
    if (element instanceof HTMLInputElement && element.type === "hidden") {
      const { parentElement } = element;
      element =
        parentElement?.querySelector<HTMLElement>("input:not([type=hidden])") ??
        parentElement?.querySelector("button") ??
        null;
    }

    if (element instanceof HTMLElement) {
      // The file inputs are visually hidden: scroll to the picker they belong to.
      const visible =
        field === RESUME_INPUT_ID || field === PHOTO_INPUT_ID
          ? (form?.querySelector(`label[for="${field}"]`) ?? element)
          : element;
      const reducedMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      // Smooth-scroll the offending field into view before focusing, so the
      // jump to a validation error feels guided rather than abrupt.
      visible.scrollIntoView({
        behavior: reducedMotion ? "auto" : "smooth",
        block: "center",
      });
      element.focus({ preventScroll: true });
    }
  }

  /** What stops the form from being sent as it is now. No effects. */
  function computeClientErrors() {
    const nextErrors: Partial<Record<keyof ApplicationFormValues, string[]>> =
      {};
    const nextQuestionErrors: Record<string, string[]> = {};
    const nextEducationErrors: EntryFieldErrors = {};
    const nextExperienceErrors: EntryFieldErrors = {};
    const personalFields = applicationConfig.sections.personal;
    const profileFields = applicationConfig.sections.profile;

    if (!fields.firstName.trim()) {
      nextErrors.firstName = [t("errors.required")];
    }

    if (!fields.lastName.trim()) {
      nextErrors.lastName = [t("errors.required")];
    }

    if (!fields.email.trim()) {
      nextErrors.email = [t("errors.required")];
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email.trim())) {
      nextErrors.email = [t("errors.emailInvalid")];
    }

    if (isFieldRequired(personalFields.phone) && !fields.phone.trim()) {
      nextErrors.phone = [t("errors.required")];
    }

    if (isFieldRequired(personalFields.address) && !fields.address.trim()) {
      nextErrors.address = [t("errors.required")];
    }

    if (isFieldRequired(personalFields.headline) && !fields.headline.trim()) {
      nextErrors.headline = [t("errors.required")];
    }

    if (isFieldRequired(personalFields.photo) && !fields.photoUrl.trim() && !reusedPhoto) {
      nextErrors.photoUrl = [t("errors.required")];
    }

    if (
      isFieldRequired(profileFields.education) &&
      educationEntries.length === 0
    ) {
      nextErrors.educationEntries = [t("errors.addEducation")];
    }

    if (
      isFieldRequired(profileFields.experience) &&
      experienceEntries.length === 0
    ) {
      nextErrors.experienceEntries = [t("errors.addExperience")];
    }

    for (const entry of educationEntries) {
      const entryErrors: Partial<
        Record<Extract<keyof EducationEntry, string>, string[]>
      > = {};
      if (!entry.school?.trim()) {
        entryErrors.school = [t("errors.schoolRequired")];
      }
      if (Object.keys(entryErrors).length > 0) {
        nextEducationErrors[entry.id] = entryErrors;
      }
    }

    for (const entry of experienceEntries) {
      const entryErrors: Partial<
        Record<Extract<keyof ExperienceEntry, string>, string[]>
      > = {};
      if (!entry.company?.trim()) {
        entryErrors.company = [t("errors.companyRequired")];
      }
      if (!entry.title?.trim()) {
        entryErrors.title = [t("errors.jobTitleRequired")];
      }
      if (Object.keys(entryErrors).length > 0) {
        nextExperienceErrors[entry.id] = entryErrors;
      }
    }

    const linkPlatforms = {
      linkedinUrl: applicationConfig.profileLinks.linkedin,
      githubUrl: applicationConfig.profileLinks.github,
      websiteUrl: applicationConfig.profileLinks.website,
    } as const;

    for (const field of ["linkedinUrl", "githubUrl", "websiteUrl"] as const) {
      const setting = linkPlatforms[field];
      const value = fields[field].trim();
      if (setting.required && !value) {
        nextErrors[field] = [t("errors.required")];
        continue;
      }
      const error = validateUrl(fields[field], t);
      if (error) {
        nextErrors[field] = [error];
      }
    }

    if (
      isFieldRequired(applicationConfig.sections.details.coverLetter) &&
      !answers.coverLetter?.trim()
    ) {
      nextErrors.coverLetter = [t("errors.required")];
    }

    for (const question of applicationConfig.questions) {
      if (question.type === "info") {
        continue;
      }

      const value = answers[question.id]?.trim() ?? "";
      if (question.required && !value) {
        nextQuestionErrors[question.id] = [t("errors.questionRequired")];
        continue;
      }
      if (question.type === "consent" && question.required && value !== "agree") {
        nextQuestionErrors[question.id] = [
          t("errors.consentQuestion"),
        ];
        continue;
      }
      if (question.type !== "url") {
        continue;
      }
      const error = validateUrl(value, t);
      if (error) {
        nextQuestionErrors[question.id] = [error];
      }
    }

    const nextResumeError = resumeFile
      ? getResumeFileValidationError(resumeFile, tStorage)
      : showResume && applicationConfig.resumeRequired && !reusedResume
        ? t("errors.resumeRequired")
        : null;
    const nextConsentError =
      showConsentCheckbox && !consentGiven ? t("errors.consentRequired") : null;

    return {
      linksAfterProfile: flatVariant,
      questionIds,
      resumeError: nextResumeError,
      fieldErrors: nextErrors,
      educationErrors: nextEducationErrors,
      experienceErrors: nextExperienceErrors,
      questionErrors: nextQuestionErrors,
      consentError: nextConsentError,
    };
  }

  function validateClientFields() {
    const errors = computeClientErrors();
    dispatch({ type: "SET_FIELD_ERRORS", errors: errors.fieldErrors });
    dispatch({ type: "SET_QUESTION_ERRORS", errors: errors.questionErrors });
    dispatch({ type: "SET_EDUCATION_ERRORS", errors: errors.educationErrors });
    dispatch({ type: "SET_EXPERIENCE_ERRORS", errors: errors.experienceErrors });

    // The optional self-identification, checked with the same rules the server applies.
    let nextSelfIdErrors: Record<string, string[]> = {};
    if (selfIdForm && formRef.current) {
      const data = new FormData(formRef.current);
      const result = parseSelfIdAnswers(selfIdForm, (field) => data.get(field));
      if (!result.ok) {
        nextSelfIdErrors = {
          [result.field ?? SELF_ID_CONSENT_FIELD]: [
            result.error === "consentRequired" ? t("selfId.consentRequired") : t("selfId.invalidAnswer"),
          ],
        };
      }
    }
    setSelfIdErrors(nextSelfIdErrors);
    setResumeError(errors.resumeError);
    setConsentError(errors.consentError);

    const [firstIssue] = collectApplyFormIssues({ ...errors, selfIdErrors: nextSelfIdErrors });
    if (firstIssue) {
      focusField(firstIssue.target);
      return false;
    }

    return true;
  }

  function showsField(field: DraftTextField) {
    switch (field) {
      case "phone":
        return showPhone;
      case "address":
        return showAddress;
      case "headline":
        return showHeadline;
      case "linkedinUrl":
        return applicationConfig.profileLinks.linkedin.enabled;
      case "githubUrl":
        return applicationConfig.profileLinks.github.enabled;
      case "websiteUrl":
        return applicationConfig.profileLinks.website.enabled;
      default:
        return true;
    }
  }

  function acceptResume(accepted: AcceptedResume) {
    const filled = DRAFT_TEXT_FIELDS.filter((field) => !fields[field] && accepted.fields[field]);
    dispatch({ type: "APPLY_AUTOFILL", extracted: accepted.fields });
    if (accepted.fields.linkedinUrl || accepted.fields.githubUrl || accepted.fields.websiteUrl) {
      setShowLinks(true);
    }
    setFromResume(new Set(filled));
    setDetected({ skills: accepted.skills, experienceYears: accepted.experienceYears });
    setReview(null);
    setAutofillMessage(
      filled.length > 0 ? t("resume.autofilled", { count: filled.length }) : t("resume.attached"),
    );
  }

  function undoAutofill() {
    dispatch({ type: "CLEAR_FIELDS", fields: [...fromResume] });
    setFromResume(new Set());
    setDetected(null);
    setAutofillMessage(t("resume.attached"));
  }

  async function handleResumeChange(file: File | null) {
    if (!showResume || isPending || isSubmittingForm) return;
    const isCurrent = startResumeSelection(resumeSelection);
    resumeBusy.current = false;
    setIsUploadingResume(false);
    setResumeError(null);
    setAutofillMessage(null);
    setDetected(null);
    setReview(null);
    setUploadProgress(null);
    setUploadedResume(null);

    if (!file) {
      setResumeFile(null);
      return;
    }

    const validationError = getResumeFileValidationError(file, tStorage);

    if (validationError) {
      setResumeFile(null);
      setResumeError(validationError);
      return;
    }

    setResumeFile(file);
    resumeBusy.current = true;
    setIsUploadingResume(true);

    try {
      // Upload via the presigned URL first (this bypasses the server-action body
      // limit), then parse the stored file on the server. The browser's
      // file.text() returns binary garbage for PDF/DOCX, so parsing must be
      // server-side where the real extractors live.
      const uploaded = await uploadResume(file, (percent) => {
        if (isCurrent()) setUploadProgress(percent);
      });
      if (!isCurrent()) return;
      setUploadedResume(uploaded);

      const parseResult = await parseResumeAction({
        key: uploaded.key,
        fileName: file.name,
        jobSlug,
        workspaceSlug,
        withoutAi,
      });

      if (!isCurrent()) return;
      if (!parseResult.ok) {
        setAutofillMessage(
          t("resume.notAutofilled"),
        );
        return;
      }

      const read = reviewResume(parseResult.fields, parseResult.readBy, fields, showsField);
      if (hasSomethingToReview(read)) setReview(read);
      else setAutofillMessage(t("resume.attached"));
    } catch (error) {
      if (!isCurrent()) return;
      // Without a connection the file stays chosen and is sent with the form.
      if (error instanceof ConnectionLost || !navigator.onLine) {
        setAutofillMessage(tDraft("uploadLater"));
        return;
      }
      setResumeFile(null);
      setUploadedResume(null);
      setResumeError(
        error instanceof Error
          ? error.message
          : t("errors.resumeRead"),
      );
    } finally {
      if (isCurrent()) {
        resumeBusy.current = false;
        setIsUploadingResume(false);
      }
    }
  }

  function handleDragOver(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(true);
  }

  function handleDragLeave(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  }

  function handleDrop(event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) {
      void handleResumeChange(file);
    }
  }

  /** The upload must target the workspace this job belongs to, not the oldest one. */
  function presignUrl(path: string) {
    return workspaceSlug
      ? `${path}?workspace=${encodeURIComponent(workspaceSlug)}`
      : path;
  }

  async function uploadResume(file: File, onProgress?: (percent: number) => void) {
    const contentType = resolveResumeContentType(file) ?? file.type;
    const presignResponse = await fetch(
      presignUrl("/api/public/v1/resume/presign"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          contentType,
          contentLength: file.size,
        }),
      },
    );

    const presignPayload = parseStoragePresignResponse(
      await presignResponse.json(),
    );

    if (!presignResponse.ok || !presignPayload) {
      throw new Error(t("errors.resumePrepare"));
    }

    if (!(await putFile(presignPayload.uploadUrl, contentType, file, onProgress))) {
      throw new Error(t("errors.resumeUpload"));
    }

    return {
      ...presignPayload,
      fileName: file.name,
      fileType: contentType,
      fileSize: file.size,
    };
  }

  async function uploadImage(file: File) {
    const presignResponse = await fetch(
      presignUrl("/api/public/v1/image/presign"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          contentType: file.type,
          contentLength: file.size,
        }),
      },
    );

    const presignPayload = parseStoragePresignResponse(
      await presignResponse.json(),
    );

    if (!presignResponse.ok || !presignPayload) {
      throw new Error(t("errors.photoPrepare"));
    }

    const uploadResponse = await fetch(presignPayload.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": file.type },
      body: file,
    });

    if (!uploadResponse.ok) {
      throw new Error(t("errors.photoUpload"));
    }

    return {
      ...presignPayload,
      fileName: file.name,
      fileType: file.type,
      fileSize: file.size,
    };
  }

  async function handlePhotoChange(file: File | null) {
    setPhotoError(null);
    setUploadedPhoto(null);

    if (!file) {
      setPhotoFile(null);
      updateField("photoUrl", "");
      return;
    }

    const validationError = getImageFileValidationError(file, tStorage);
    if (validationError) {
      setPhotoFile(null);
      updateField("photoUrl", "");
      setPhotoError(validationError);
      return;
    }

    setPhotoFile(file);
    setIsUploadingPhoto(true);

    try {
      const uploaded = await uploadImage(file);
      setUploadedPhoto(uploaded);
      updateField("photoUrl", uploaded.fileUrl);
    } catch (error) {
      setPhotoFile(null);
      updateField("photoUrl", "");
      setPhotoError(
        error instanceof Error
          ? error.message
          : t("errors.photoRetry"),
      );
    } finally {
      setIsUploadingPhoto(false);
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (resumeBusy.current || sending.current || isPending || isSubmittingForm) return;
    setPhotoError(null);

    if (!validateClientFields()) {
      return;
    }

    if (!navigator.onLine) {
      setSendState({ status: "error", message: tDraft("submitOffline") });
      return;
    }

    sending.current = true;
    setSendState(null);
    setIsSubmittingForm(true);

    try {
      // Reuse the file already uploaded during autofill; only re-upload if the
      // selected file changed since then.
      const uploaded = resumeFile
        ? uploadedResume &&
          uploadedResume.fileName === resumeFile.name &&
          uploadedResume.fileSize === resumeFile.size
          ? uploadedResume
          : await uploadResume(resumeFile)
        : null;
      const uploadedImage = photoFile
        ? uploadedPhoto &&
          uploadedPhoto.fileName === photoFile.name &&
          uploadedPhoto.fileSize === photoFile.size
          ? uploadedPhoto
          : await uploadImage(photoFile)
        : uploadedPhoto;
      const form = formRef.current;

      if (!form) {
        throw new Error(t("errors.formUnavailable"));
      }

      const formData = new FormData(form);
      if (uploaded) {
        formData.set("resumeUrl", uploaded.fileUrl);
        formData.set("resumeKey", uploaded.key);
        formData.set("resumeFileName", uploaded.fileName);
        formData.set("resumeFileType", uploaded.fileType);
        formData.set("resumeFileSize", String(uploaded.fileSize));
      }
      if (uploadedImage) {
        formData.set("photoUrl", uploadedImage.fileUrl);
      }
      formData.set("educationEntries", JSON.stringify(educationEntries));
      formData.set("experienceEntries", JSON.stringify(experienceEntries));
      formData.delete("location");
      for (const field of [
        "linkedinUrl",
        "githubUrl",
        "websiteUrl",
        ...applicationConfig.questions
          .filter((question) => question.type === "url")
          .map((question) => question.id),
      ]) {
        const value = formData.get(field);
        if (typeof value === "string") formData.set(field, withScheme(value));
      }
      if (consentGiven) {
        formData.set("consentGiven", "true");
      }

      setIsSubmittingForm(false);
      startTransition(async () => {
        try {
          setSendState(await action(initialState, formData));
        } catch {
          // The server may or may not have it: sending again is safe.
          setSendState({ status: "error", message: tDraft("submitLost") });
        } finally {
          sending.current = false;
        }
      });
      setCaptchaResetKey((key) => key + 1);
    } catch (error) {
      sending.current = false;
      setIsSubmittingForm(false);
      setResumeError(
        error instanceof Error
          ? error.message
          : t("errors.resumeRetry"),
      );
    }
  }

  useEffect(() => {
    if (state.status !== "error") {
      return;
    }

    const firstFieldError = state.fieldErrors
      ? Object.keys(state.fieldErrors).find(
          (field) =>
            state.fieldErrors?.[field as keyof ApplicationFormValues]?.length,
        )
      : undefined;
    const firstQuestionError = state.questionErrors
      ? Object.keys(state.questionErrors)[0]
      : undefined;
    const firstEducationError = state.educationErrors
      ? Object.keys(state.educationErrors)[0]
      : undefined;
    const firstExperienceError = state.experienceErrors
      ? Object.keys(state.experienceErrors)[0]
      : undefined;
    const firstError =
      focusTargetForField(firstFieldError) ??
      firstQuestionError ??
      (firstEducationError
        ? `education-school-${firstEducationError}`
        : undefined) ??
      (firstExperienceError
        ? `experience-company-${firstExperienceError}`
        : undefined) ??
      (state.selfIdErrors ? Object.keys(state.selfIdErrors)[0] : undefined);

    if (firstError) {
      focusField(firstError);
    }
  }, [state]);

  const newApplicationId = portal && state.status === "success" ? state.applicationId : undefined;
  useEffect(() => {
    if (newApplicationId) router.push(`/portal/applications/${newApplicationId}` as Route);
  }, [newApplicationId, router]);

  const sentOk = state.status === "success";
  const markDraftSent = draft.markSent;
  const marked = useRef(false);
  useEffect(() => {
    if (!sentOk || marked.current) return;
    marked.current = true;
    markDraftSent();
  }, [sentOk, markDraftSent]);

  if (state.status === "success") {
    return (
      <div className="rounded-lg border border-zinc-200 bg-white p-8 text-center dark:border-zinc-800 dark:bg-zinc-900/60">
        <span
          className="mx-auto flex size-12 items-center justify-center rounded-full text-[var(--board-primary-contrast)]"
          style={{ backgroundColor: "var(--board-primary)" }}
          aria-hidden
        >
          <Check className="size-6" strokeWidth={2.5} />
        </span>
        <p className="mt-4 text-xs font-medium uppercase tracking-[0.08em] text-zinc-500 dark:text-zinc-400">
          {t("success.eyebrow")}
        </p>
        <h2 className="mt-2 text-xl font-semibold text-zinc-900 dark:text-zinc-100">
          {t("success.title")}
        </h2>
        <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-zinc-600 dark:text-zinc-400">
          {state.message ?? tProfile("submitted")}
        </p>
        {newApplicationId ? (
          <Link
            href={`/portal/applications/${newApplicationId}` as Route}
            className="mt-4 inline-flex min-h-11 items-center text-sm font-medium text-zinc-900 underline underline-offset-2 dark:text-zinc-100"
          >
            {tProfile("viewApplication")}
          </Link>
        ) : showPortalOnSuccess ? (
          <Link
            href="/portal/login"
            className="mt-4 inline-block text-sm font-medium text-zinc-900 underline underline-offset-2 dark:text-zinc-100"
          >
            {tPortal("openPortal")}
          </Link>
        ) : null}
      </div>
    );
  }

  // Resume status tail (messages + detected badges + errors) , identical across
  // variants, so it's built once and dropped into either resume block.
  const resumeStatus = (
    <>
      {isUploadingResume ? (
        <p className="mt-2 rounded-md bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-800/50 dark:text-zinc-400">
          {uploadProgress !== null && uploadProgress < 100
            ? tDraft("uploading", { percent: uploadProgress })
            : t("resume.reading")}
          {uploadProgress !== null && uploadProgress < 100 ? (
            <progress
              className="mt-1 block h-1.5 w-full accent-[var(--board-primary)]"
              max={100}
              value={uploadProgress}
              aria-label={tDraft("uploadLabel")}
            />
          ) : null}
        </p>
      ) : autofillMessage ? (
        <p role="status" className="mt-2 rounded-md bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-800/50 dark:text-zinc-400">
          {autofillMessage}
        </p>
      ) : null}
      {fromResume.size > 0 ? (
        <button
          type="button"
          onClick={undoAutofill}
          className="mt-1 inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
        >
          {tDraft("review.undo")}
        </button>
      ) : null}
      {aiResumeReading ? (
        <div className="mt-2 text-left text-xs text-zinc-500 dark:text-zinc-400">
          <p>{tDraft("ai.notice")}</p>
          <SwitchRow checked={withoutAi} onChange={setWithoutAi}>
            {tDraft("ai.without")}
          </SwitchRow>
        </div>
      ) : null}
      <p role="status" className="sr-only">
        {review ? tDraft("review.announce") : ""}
      </p>
      {review ? (
        <ResumeReview
          review={stillEmpty(review, fields)}
          label={issueLabel}
          onAccept={acceptResume}
          onDiscard={() => {
            setReview(null);
            setAutofillMessage(t("resume.attached"));
          }}
        />
      ) : null}
      {detected &&
      (detected.skills.length > 0 ||
        detected.experienceYears !== undefined ||
        detected.education) ? (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {detected.experienceYears !== undefined ? (
            <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              {t("resume.experienceYears", { years: detected.experienceYears })}
            </span>
          ) : null}
          {detected.education ? (
            <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              {detected.education}
            </span>
          ) : null}
          {detected.skills.slice(0, 8).map((skill) => (
            <span
              key={skill}
              className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            >
              {skill}
            </span>
          ))}
        </div>
      ) : null}
      {resumeError ? (
        <p className="mt-2 text-xs font-medium text-red-600">{resumeError}</p>
      ) : null}
      <FieldError errors={fieldErrorsFor(state, "resumeUrl")} />
    </>
  );

  const photoStatus = (
    <>
      {isUploadingPhoto ? (
        <p className="mt-2 rounded-md bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-800/50 dark:text-zinc-400">
          {t("photo.uploading")}
        </p>
      ) : photoFile ? (
        <p className="mt-2 rounded-md bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-800/50 dark:text-zinc-400">
          {photoFile.name}
        </p>
      ) : null}
      {photoError ? (
        <p className="mt-2 text-xs font-medium text-red-600">{photoError}</p>
      ) : null}
      <FieldError errors={mergeErrors(fieldErrorsFor(state, "photoUrl"), clientFieldErrors.photoUrl)} />
    </>
  );

  const profileSectionEnabled = showEducation || showExperience;
  const entryCardClass = flatVariant
    ? "space-y-4 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/50"
    : "space-y-4 rounded-lg border border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-zinc-900/40";
  const subLabelClass =
    "text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400";
  const secondaryButtonBase = flatVariant
    ? "inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3.5 py-2 text-sm font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-zinc-600 dark:hover:bg-zinc-800/50"
    : "inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-sm font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-600 dark:hover:bg-zinc-800/50";;
  const secondaryButtonClass = isPlayful ? secondaryButtonBase.replace("rounded-lg", "rounded-xl") : secondaryButtonBase;
  const removeButtonClass =
    "inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 transition hover:text-zinc-900 dark:hover:text-zinc-100";
  const educationFieldErrors = mergeErrors(
    fieldErrorsFor(state, "educationEntries"),
    clientFieldErrors.educationEntries,
  );
  const experienceFieldErrors = mergeErrors(
    fieldErrorsFor(state, "experienceEntries"),
    clientFieldErrors.experienceEntries,
  );

  function renderEducationEntry(entry: EducationEntry, index: number) {
    const entryErrors = state.educationErrors?.[entry.id] ?? {};
    const clientErrors = clientEducationErrors[entry.id] ?? {};

    return (
      <div key={entry.id} className={entryCardClass}>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className={subLabelClass}>{t("education.entryLabel", { number: index + 1 })}</p>
            <p className="mt-1 text-sm font-medium text-zinc-900 dark:text-zinc-100">
              {t("education.entryHint")}
            </p>
          </div>
          <button
            type="button"
            onClick={() => removeEducationEntry(entry.id)}
            className={removeButtonClass}
          >
            <TrashIcon className="size-3.5" />
            {t("actions.remove")}
          </button>
        </div>
        <FieldError
          errors={mergeErrors(entryErrors._entry, clientErrors._entry)}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <FieldLabel ashby={flatVariant} required>
              {t("education.school")}
            </FieldLabel>
            <input
              id={`education-school-${entry.id}`}
              name={`education-school-${entry.id}`}
              type="text"
              value={entry.school}
              onChange={(event) =>
                updateEducationEntry(entry.id, "school", event.target.value)
              }
              placeholder={t("education.schoolPlaceholder")}
              className={`${input} mt-1.5`}
            />
            <FieldError
              errors={mergeErrors(
                entryErrorFor(state.educationErrors ?? {}, entry.id, "school"),
                entryErrorFor(clientEducationErrors, entry.id, "school"),
              )}
            />
          </label>
          <label className="block">
            <FieldLabel ashby={flatVariant}>{t("education.degree")}</FieldLabel>
            <input
              id={`education-degree-${entry.id}`}
              name={`education-degree-${entry.id}`}
              type="text"
              value={entry.degree ?? ""}
              onChange={(event) =>
                updateEducationEntry(entry.id, "degree", event.target.value)
              }
              placeholder={t("education.degreePlaceholder")}
              className={`${input} mt-1.5`}
            />
            <FieldError
              errors={mergeErrors(
                entryErrorFor(state.educationErrors ?? {}, entry.id, "degree"),
                entryErrorFor(clientEducationErrors, entry.id, "degree"),
              )}
            />
          </label>
          <label className="block">
            <FieldLabel ashby={flatVariant}>{t("education.field")}</FieldLabel>
            <input
              id={`education-field-${entry.id}`}
              name={`education-field-${entry.id}`}
              type="text"
              value={entry.field ?? ""}
              onChange={(event) =>
                updateEducationEntry(entry.id, "field", event.target.value)
              }
              placeholder={t("education.fieldPlaceholder")}
              className={`${input} mt-1.5`}
            />
            <FieldError
              errors={mergeErrors(
                entryErrorFor(state.educationErrors ?? {}, entry.id, "field"),
                entryErrorFor(clientEducationErrors, entry.id, "field"),
              )}
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <FieldLabel ashby={flatVariant}>{t("common.startDate")}</FieldLabel>
              <input
                id={`education-startDate-${entry.id}`}
                name={`education-startDate-${entry.id}`}
                type="month"
                value={entry.startDate ?? ""}
                onChange={(event) =>
                  updateEducationEntry(
                    entry.id,
                    "startDate",
                    event.target.value,
                  )
                }
                className={`${input} mt-1.5`}
              />
              <FieldError
                errors={mergeErrors(
                  entryErrorFor(
                    state.educationErrors ?? {},
                    entry.id,
                    "startDate",
                  ),
                  entryErrorFor(clientEducationErrors, entry.id, "startDate"),
                )}
              />
            </label>
            <label className="block">
              <FieldLabel ashby={flatVariant}>{t("common.endDate")}</FieldLabel>
              <input
                id={`education-endDate-${entry.id}`}
                name={`education-endDate-${entry.id}`}
                type="month"
                value={entry.endDate ?? ""}
                onChange={(event) =>
                  updateEducationEntry(entry.id, "endDate", event.target.value)
                }
                className={`${input} mt-1.5`}
              />
              <FieldError
                errors={mergeErrors(
                  entryErrorFor(
                    state.educationErrors ?? {},
                    entry.id,
                    "endDate",
                  ),
                  entryErrorFor(clientEducationErrors, entry.id, "endDate"),
                )}
              />
            </label>
          </div>
        </div>
        <label className="block">
          <FieldLabel ashby={flatVariant}>{t("common.description")}</FieldLabel>
          <textarea
            id={`education-description-${entry.id}`}
            name={`education-description-${entry.id}`}
            rows={3}
            value={entry.description ?? ""}
            onChange={(event) =>
              updateEducationEntry(entry.id, "description", event.target.value)
            }
            placeholder={t("education.descriptionPlaceholder")}
            className={`${textarea} mt-1.5`}
          />
          <FieldError
            errors={mergeErrors(
              entryErrorFor(
                state.educationErrors ?? {},
                entry.id,
                "description",
              ),
              entryErrorFor(clientEducationErrors, entry.id, "description"),
            )}
          />
        </label>
      </div>
    );
  }

  function renderExperienceEntry(entry: ExperienceEntry, index: number) {
    const entryErrors = state.experienceErrors?.[entry.id] ?? {};
    const clientErrors = clientExperienceErrors[entry.id] ?? {};

    return (
      <div key={entry.id} className={entryCardClass}>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className={subLabelClass}>{t("experience.entryLabel", { number: index + 1 })}</p>
            <p className="mt-1 text-sm font-medium text-zinc-900 dark:text-zinc-100">
              {t("experience.entryHint")}
            </p>
          </div>
          <button
            type="button"
            onClick={() => removeExperienceEntry(entry.id)}
            className={removeButtonClass}
          >
            <TrashIcon className="size-3.5" />
            {t("actions.remove")}
          </button>
        </div>
        <FieldError
          errors={mergeErrors(entryErrors._entry, clientErrors._entry)}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <FieldLabel ashby={flatVariant} required>
              {t("experience.company")}
            </FieldLabel>
            <input
              id={`experience-company-${entry.id}`}
              name={`experience-company-${entry.id}`}
              type="text"
              value={entry.company}
              onChange={(event) =>
                updateExperienceEntry(entry.id, "company", event.target.value)
              }
              placeholder={t("experience.companyPlaceholder")}
              className={`${input} mt-1.5`}
            />
            <FieldError
              errors={mergeErrors(
                entryErrorFor(
                  state.experienceErrors ?? {},
                  entry.id,
                  "company",
                ),
                entryErrorFor(clientExperienceErrors, entry.id, "company"),
              )}
            />
          </label>
          <label className="block">
            <FieldLabel ashby={flatVariant} required>
              {t("experience.jobTitle")}
            </FieldLabel>
            <input
              id={`experience-title-${entry.id}`}
              name={`experience-title-${entry.id}`}
              type="text"
              value={entry.title}
              onChange={(event) =>
                updateExperienceEntry(entry.id, "title", event.target.value)
              }
              placeholder={t("experience.jobTitlePlaceholder")}
              className={`${input} mt-1.5`}
            />
            <FieldError
              errors={mergeErrors(
                entryErrorFor(state.experienceErrors ?? {}, entry.id, "title"),
                entryErrorFor(clientExperienceErrors, entry.id, "title"),
              )}
            />
          </label>
          <label className="block">
            <FieldLabel ashby={flatVariant}>{t("experience.location")}</FieldLabel>
            <input
              id={`experience-location-${entry.id}`}
              name={`experience-location-${entry.id}`}
              type="text"
              value={entry.location ?? ""}
              onChange={(event) =>
                updateExperienceEntry(entry.id, "location", event.target.value)
              }
              placeholder={t("experience.locationPlaceholder")}
              className={`${input} mt-1.5`}
            />
            <FieldError
              errors={mergeErrors(
                entryErrorFor(
                  state.experienceErrors ?? {},
                  entry.id,
                  "location",
                ),
                entryErrorFor(clientExperienceErrors, entry.id, "location"),
              )}
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <FieldLabel ashby={flatVariant}>{t("common.startDate")}</FieldLabel>
              <input
                id={`experience-startDate-${entry.id}`}
                name={`experience-startDate-${entry.id}`}
                type="month"
                value={entry.startDate ?? ""}
                onChange={(event) =>
                  updateExperienceEntry(
                    entry.id,
                    "startDate",
                    event.target.value,
                  )
                }
                className={`${input} mt-1.5`}
              />
              <FieldError
                errors={mergeErrors(
                  entryErrorFor(
                    state.experienceErrors ?? {},
                    entry.id,
                    "startDate",
                  ),
                  entryErrorFor(clientExperienceErrors, entry.id, "startDate"),
                )}
              />
            </label>
            <label className="block">
              <FieldLabel ashby={flatVariant}>{t("common.endDate")}</FieldLabel>
              <input
                id={`experience-endDate-${entry.id}`}
                name={`experience-endDate-${entry.id}`}
                type="month"
                value={entry.endDate ?? ""}
                onChange={(event) =>
                  updateExperienceEntry(entry.id, "endDate", event.target.value)
                }
                disabled={Boolean(entry.current)}
                className={`${input} mt-1.5`}
              />
              <FieldError
                errors={mergeErrors(
                  entryErrorFor(
                    state.experienceErrors ?? {},
                    entry.id,
                    "endDate",
                  ),
                  entryErrorFor(clientExperienceErrors, entry.id, "endDate"),
                )}
              />
            </label>
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
          <input
            id={`experience-current-${entry.id}`}
            name={`experience-current-${entry.id}`}
            type="checkbox"
            checked={Boolean(entry.current)}
            onChange={(event) =>
              updateExperienceEntry(entry.id, "current", event.target.checked)
            }
            className="size-4 rounded border-zinc-300 text-[var(--board-primary)] focus:ring-[var(--board-primary)]"
          />
          {t("experience.current")}
        </label>
        <label className="block">
          <FieldLabel ashby={flatVariant}>{t("common.description")}</FieldLabel>
          <textarea
            id={`experience-description-${entry.id}`}
            name={`experience-description-${entry.id}`}
            rows={4}
            value={entry.description ?? ""}
            onChange={(event) =>
              updateExperienceEntry(entry.id, "description", event.target.value)
            }
            placeholder={t("experience.descriptionPlaceholder")}
            className={`${textarea} mt-1.5`}
          />
          <FieldError
            errors={mergeErrors(
              entryErrorFor(
                state.experienceErrors ?? {},
                entry.id,
                "description",
              ),
              entryErrorFor(clientExperienceErrors, entry.id, "description"),
            )}
          />
        </label>
      </div>
    );
  }

  const missing = collectApplyFormIssues({ ...computeClientErrors(), selfIdErrors: {} });

  const profileDiffers =
    portal !== undefined &&
    (DRAFT_TEXT_FIELDS.some(
      (field) => initial.fields[field] && showsField(field) && fields[field] !== initial.fields[field],
    ) ||
      (showEducation &&
        initial.educationEntries.length > 0 &&
        JSON.stringify(educationEntries) !== JSON.stringify(initial.educationEntries)) ||
      (showExperience &&
        initial.experienceEntries.length > 0 &&
        JSON.stringify(experienceEntries) !== JSON.stringify(initial.experienceEntries)));
  const reusedLabels = portal
    ? [
        ...DRAFT_TEXT_FIELDS.filter(
          (field) => field !== "lastName" && initial.fields[field] && showsField(field),
        ).map((field) => (field === "firstName" ? tProfile("name") : issueLabel(field))),
        ...(portal.hasPhoto && showPhoto ? [issueLabel("photoUrl")] : []),
        ...(showEducation && initial.educationEntries.length ? [issueLabel("educationEntries")] : []),
        ...(showExperience && initial.experienceEntries.length ? [issueLabel("experienceEntries")] : []),
        ...(portal.resume && showResume ? [issueLabel("resume")] : []),
      ]
    : [];

  const submitExtras = (
    <>
      {profileDiffers ? <SaveToProfile checked={saveToProfile} onChange={setSaveToProfile} /> : null}
      {draftEmailEnabled ? (
        <SaveForLater
          jobSlug={jobSlug}
          workspaceSlug={workspaceSlug}
          content={draftContent}
          handle={draft.handle}
          online={draft.online}
          captchaToken={() => {
            const data = formRef.current ? new FormData(formRef.current) : null;
            const value = CAPTCHA_FIELDS.map((name) => data?.get(name)).find(Boolean);
            return typeof value === "string" ? value : null;
          }}
          onSaved={draft.setHandle}
          onSpentCaptcha={() => setCaptchaResetKey((key) => key + 1)}
        />
      ) : null}
      {submitErrors}
    </>
  );

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={handleSubmit}
      // Harly shows every problem at once, in the candidate's language; the
      // browser's own bubbles stop at the first one.
      noValidate
      // The file inputs are visually hidden, so their picker shows the focus.
      className={cn(
        flatVariant ? "space-y-8" : "space-y-6",
        // What has the focus must not sit under the phone's footer.
        portal
          ? "max-sm:[&_:is(input,textarea,select,button)]:scroll-mb-36"
          : "max-sm:[&_:is(input,textarea,select,button)]:scroll-mb-20",
        "[&:has(#resumeFile:focus)_label[for=resumeFile]]:outline-2 [&:has(#resumeFile:focus)_label[for=resumeFile]]:outline-offset-2 [&:has(#resumeFile:focus)_label[for=resumeFile]]:outline-[color:var(--board-primary)]",
        "[&:has(#photoFile:focus)_label[for=photoFile]]:outline-2 [&:has(#photoFile:focus)_label[for=photoFile]]:outline-offset-2 [&:has(#photoFile:focus)_label[for=photoFile]]:outline-[color:var(--board-primary)]",
      )}
    >
      <HoneypotField />
      <AttributionFields />
      <input type="hidden" name="formVersion" value={formVersion(applicationConfig, resolvedConsentText)} />
      <input type="hidden" name="draftHandle" value={draft.handle ?? ""} />
      {portal ? (
        <>
          <input type="hidden" name="portalPerson" value={portal.candidateId} />
          <input type="hidden" name="reuseResumeId" value={reusedResume?.id ?? ""} />
          <input type="hidden" name="reuseProfilePhoto" value={reusedPhoto ? "1" : ""} />
          <input type="hidden" name="saveToProfile" value={String(profileDiffers && saveToProfile)} />
          <ProfileNotice items={reusedLabels} />
        </>
      ) : null}
      <DraftNotices draft={draft} label={issueLabel} />
      <input
        id="resumeFile"
        type="file"
        aria-label={t("resume.uploadResume")}
        accept=".pdf,.doc,.docx,.txt,.json"
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void handleResumeChange(file);
        }}
      />
      <input
        id="photoFile"
        type="file"
        aria-label={t("photo.label")}
        accept="image/png,image/jpeg,image/svg+xml,image/webp"
        className="sr-only"
        onChange={(event) => {
          void handlePhotoChange(event.target.files?.[0] ?? null);
        }}
      />
      <input type="hidden" name="photoUrl" value={fields.photoUrl} />
      {/* Hidden fields for resume-parsed data */}
      <input
        type="hidden"
        name="skills"
        value={detected?.skills ? JSON.stringify(detected.skills) : "[]"}
      />
      <input
        type="hidden"
        name="experienceYears"
        value={detected?.experienceYears ?? ""}
      />

      {isAshby || isJoin ? (
        /* ─────────────────────── Ashby / Join flat layout ─────────────────────── */
        <>
          {/* Resume */}
          {showResume ? (
            isJoin ? (
              <div className={cn("space-y-4", reveal)} style={{ animationDelay: "0ms" }}>
                <div className="border-b border-zinc-200 pb-2.5 dark:border-zinc-800">
                  <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                    {t("resume.heading")}
                    {applicationConfig.resumeRequired ? <span className={requiredMarkClass}>*</span> : null}
                  </h2>
                </div>
                {resumeFile ? (
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-zinc-200 px-4 py-3 dark:border-zinc-800">
                    <p className="flex items-center gap-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                      <span
                        className="inline-flex size-5 items-center justify-center rounded-full text-[var(--board-primary-contrast)]"
                        style={{ backgroundColor: "var(--board-primary)" }}
                        aria-hidden
                      >
                        <Check className="size-3" strokeWidth={3} />
                      </span>
                      {resumeFile.name} ({formatFileSize(resumeFile.size)})
                    </p>
                    <label
                      htmlFor="resumeFile"
                      className="cursor-pointer text-sm font-medium underline underline-offset-2"
                      style={{ color: "var(--board-primary)" }}
                    >
                      {t("resume.replace")}
                    </label>
                  </div>
                ) : (
                  <label
                    htmlFor="resumeFile"
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    className={cn(
                      "group flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-10 text-center transition",
                      isDragging
                        ? "border-[color:var(--board-primary)] bg-[color:var(--board-primary)]/5"
                        : "border-zinc-300 hover:border-zinc-400 dark:border-zinc-700 dark:hover:border-zinc-500",
                    )}
                  >
                    <span
                      className="flex size-12 items-center justify-center rounded-full transition-transform duration-150 group-hover:-translate-y-0.5 motion-reduce:transform-none"
                      style={{
                        backgroundColor:
                          "color-mix(in srgb, var(--board-primary) 10%, transparent)",
                        color: "var(--board-primary)",
                      }}
                      aria-hidden
                    >
                      <UploadCloud className="size-5" strokeWidth={1.6} />
                    </span>
                    <p className="text-sm text-zinc-700 dark:text-zinc-300">
                      {isDragging
                        ? t.rich("resume.dropJoinActive", {
                            accent: (chunks) => dropAccent(chunks, "font-semibold"),
                          })
                        : t.rich("resume.dropJoin", {
                            accent: (chunks) => dropAccent(chunks, "font-semibold"),
                          })}
                    </p>
                    <p className="text-xs text-zinc-400 dark:text-zinc-500">
                      {t("resume.formats")}
                    </p>
                  </label>
                )}
                {resumeStatus}
              </div>
            ) : (
              <div
                className={cn(cardClass, reveal)}
                style={{ animationDelay: "0ms" }}
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex items-start gap-3">
                    <span
                      className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-lg"
                      style={{
                        backgroundColor:
                          "color-mix(in srgb, var(--board-primary) 12%, transparent)",
                        color: "var(--board-primary)",
                      }}
                      aria-hidden
                    >
                      <Upload className="size-[18px]" strokeWidth={1.8} />
                    </span>
                    <div>
                      <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {t("resume.autofillTitle")}
                        {applicationConfig.resumeRequired ? <span className={requiredMarkClass}>*</span> : null}
                      </p>
                      <p className="mt-1 max-w-sm text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                        {t("resume.autofillHint")}
                      </p>
                    </div>
                  </div>
                  {/* One way to upload: the dropzone below. Once a file is in, replacing it lives here. */}
                  {resumeFile ? (
                    <label
                      htmlFor="resumeFile"
                      className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg border px-4 text-sm font-semibold transition-transform duration-150 active:scale-[0.98]"
                      style={{
                        borderColor:
                          "color-mix(in srgb, var(--board-primary) 40%, transparent)",
                        color: "var(--board-primary)",
                      }}
                    >
                      {t("resume.replaceFile")}
                    </label>
                  ) : null}
                </div>

                {resumeFile ? (
                  <p className="mt-4 flex items-center gap-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    <span
                      className="inline-flex size-5 items-center justify-center rounded-full text-[var(--board-primary-contrast)]"
                      style={{ backgroundColor: "var(--board-primary)" }}
                      aria-hidden
                    >
                      <Check className="size-3" strokeWidth={3} />
                    </span>
                    {resumeFile.name} ({formatFileSize(resumeFile.size)})
                  </p>
                ) : (
                  <label
                    htmlFor="resumeFile"
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    className={cn(
                      "group mt-4 flex cursor-pointer flex-col items-center gap-3 rounded-lg border border-dashed bg-zinc-50/50 px-6 py-7 text-center transition hover:bg-zinc-50 dark:bg-zinc-800/30 dark:hover:bg-zinc-800/50 sm:flex-row sm:justify-center sm:gap-4 sm:text-left",
                      isDragging
                        ? "border-[color:var(--board-primary)] bg-[color:var(--board-primary)]/5"
                        : "border-zinc-300 hover:border-zinc-400 dark:border-zinc-700 dark:hover:border-zinc-500",
                    )}
                  >
                    <span
                      className="inline-flex h-10 items-center gap-2 rounded-lg border bg-white px-4 text-sm font-semibold transition-transform duration-150 group-active:scale-[0.98] dark:bg-zinc-900"
                      style={{
                        borderColor:
                          "color-mix(in srgb, var(--board-primary) 40%, transparent)",
                        color: "var(--board-primary)",
                      }}
                    >
                      <Paperclip className="size-4" strokeWidth={2} />
                      {isDragging ? t("resume.dropHere") : t("resume.uploadFile")}
                    </span>
                    <span className="text-sm text-zinc-500 dark:text-zinc-400">
                      {isDragging ? t("resume.releaseToUpload") : t("resume.orDragDropHere")}
                    </span>
                  </label>
                )}
                {!resumeFile ? (
                  <p className="mt-2 text-center text-xs text-zinc-400 dark:text-zinc-500 sm:text-left">
                    {t("resume.formats")}
                  </p>
                ) : null}
                {resumeStatus}
              </div>
            )
          ) : null}

          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            <span className={requiredMarkClass}>*</span> {t("common.requiredFields")}
          </p>

          {/* Personal Information */}
          <section
            className={cn("space-y-4", reveal)}
            style={{ animationDelay: "80ms" }}
          >
            <div className="flex items-center justify-between border-b border-zinc-200 pb-2.5 dark:border-zinc-800">
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                {t("sections.personalInfo")}
              </h2>
              <button
                type="button"
                onClick={clearPersonalInfo}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 transition hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                <TrashIcon className="size-3.5" />
                {t("actions.clear")}
              </button>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <FieldLabel ashby required>
                  {t("common.firstName")}
                </FieldLabel>
                <input
                  name="firstName"
                  type="text"
                  autoComplete="given-name"
                  value={fields.firstName}
                  onChange={(event) =>
                    updateField("firstName", event.target.value)
                  }
                  placeholder={t("common.typeHere")}
                  className={`${input} mt-1.5`}
                />
                <FieldError errors={mergeErrors(fieldErrorsFor(state, "firstName"), clientFieldErrors.firstName)} />
                {fromResumeNote("firstName")}
              </label>

              <label className="block">
                <FieldLabel ashby required>
                  {t("common.lastName")}
                </FieldLabel>
                <input
                  name="lastName"
                  type="text"
                  autoComplete="family-name"
                  value={fields.lastName}
                  onChange={(event) =>
                    updateField("lastName", event.target.value)
                  }
                  placeholder={t("common.typeHere")}
                  className={`${input} mt-1.5`}
                />
                <FieldError errors={mergeErrors(fieldErrorsFor(state, "lastName"), clientFieldErrors.lastName)} />
                {fromResumeNote("lastName")}
              </label>
            </div>

            <label className="block">
              <FieldLabel ashby required>
                {t("common.email")}
              </FieldLabel>
              <input
                name="email"
                type="email"
                autoComplete="email"
                value={fields.email}
                onChange={(event) => updateField("email", event.target.value)}
                placeholder={t("common.emailPlaceholder")}
                className={`${input} mt-1.5`}
              />
              <FieldError errors={mergeErrors(fieldErrorsFor(state, "email"), clientFieldErrors.email)} />
              {fromResumeNote("email")}
            </label>

            {showPhoto ? (
              <div className="block">
                <FieldLabel
                  ashby
                  required={isFieldRequired(
                    applicationConfig.sections.personal.photo,
                  )}
                >
                  {t("photo.label")}
                </FieldLabel>
                <label
                  htmlFor="photoFile"
                  className="mt-1.5 flex cursor-pointer items-center justify-between rounded-lg border border-dashed border-input px-4 py-3 text-sm text-foreground transition hover:border-ring hover:bg-muted"
                >
                  <span>
                    {photoFile ? photoFile.name : t("photo.uploadPlaceholder")}
                  </span>
                  <span className="text-xs text-muted-foreground">PNG, JPG, WEBP</span>
                </label>
                {photoStatus}
              </div>
            ) : null}

            {showPhone ? (
              <label className="block">
                <FieldLabel ashby required={isFieldRequired(applicationConfig.sections.personal.phone)}>{t("common.phone")}</FieldLabel>
                <PhoneInput
                  name="phone"
                  autoComplete="tel"
                  value={fields.phone}
                  onChange={(v) => updateField("phone", v)}
                  defaultCountry={phoneCountry}
                  className="mt-1.5"
                />
                <p className={hintClass}>
                  {t("common.phoneHint")}
                </p>
                <FieldError errors={mergeErrors(fieldErrorsFor(state, "phone"), clientFieldErrors.phone)} />
                {fromResumeNote("phone")}
              </label>
            ) : null}

            {showAddress ? (
              <label className="block">
                <FieldLabel
                  ashby
                  required={isFieldRequired(
                    applicationConfig.sections.personal.address,
                  )}
                >
                  {t("common.address")}
                </FieldLabel>
                <div className="relative mt-1.5">
                  <InputIcon>
                    <MapPin className="size-4" strokeWidth={1.8} />
                  </InputIcon>
                  <input
                    name="address"
                    type="text"
                    autoComplete="street-address"
                    value={fields.address}
                    onChange={(event) =>
                      updateField("address", event.target.value)
                    }
                    placeholder={t("common.addressPlaceholder")}
                    className={`${input} ${inputIconClass}`}
                  />
                </div>
                <p className={hintClass}>
                  {t("common.addressHint")}
                </p>
                <FieldError errors={mergeErrors(fieldErrorsFor(state, "address"), clientFieldErrors.address)} />
                {fromResumeNote("address")}
              </label>
            ) : null}

            {showHeadline ? (
              <label className="block">
                <FieldLabel
                  ashby
                  required={isFieldRequired(
                    applicationConfig.sections.personal.headline,
                  )}
                >
                  {t("common.headline")}
                </FieldLabel>
                <input
                  name="headline"
                  type="text"
                  value={fields.headline}
                  onChange={(event) =>
                    updateField("headline", event.target.value)
                  }
                  placeholder={t("common.headlinePlaceholder")}
                  className={`${input} mt-1.5`}
                />
                <FieldError errors={mergeErrors(fieldErrorsFor(state, "headline"), clientFieldErrors.headline)} />
                {fromResumeNote("headline")}
              </label>
            ) : null}
          </section>

          {/* Profile */}
          {profileSectionEnabled ? (
            <section
              className={cn("space-y-4", reveal)}
              style={{ animationDelay: "160ms" }}
            >
              <div className="border-b border-zinc-200 pb-2.5 dark:border-zinc-800">
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  {t("sections.profile")}
                </h2>
              </div>
              <div className="space-y-5">
                {showEducation ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {t("profile.education")}
                          {isFieldRequired(
                            applicationConfig.sections.profile.education,
                          ) ? (
                            <span className={requiredMarkClass}>*</span>
                          ) : null}
                        </p>
                        <p className={hintClass}>
                          {t("profile.educationHint")}
                        </p>
                      </div>
                      <button
                        id="education-add-button"
                        name="educationEntries"
                        type="button"
                        onClick={addEducationEntry}
                        className={secondaryButtonClass}
                      >
                        <Plus className="size-4" strokeWidth={2} />
                        {t("profile.addEducation")}
                      </button>
                    </div>
                    <FieldError errors={educationFieldErrors} />
                    {educationEntries.length > 0 ? (
                      <div className="space-y-4">
                        {educationEntries.map(renderEducationEntry)}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {showExperience ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {t("profile.experience")}
                          {isFieldRequired(
                            applicationConfig.sections.profile.experience,
                          ) ? (
                            <span className={requiredMarkClass}>*</span>
                          ) : null}
                        </p>
                        <p className={hintClass}>
                          {t("profile.experienceHint")}
                        </p>
                      </div>
                      <button
                        id="experience-add-button"
                        name="experienceEntries"
                        type="button"
                        onClick={addExperienceEntry}
                        className={secondaryButtonClass}
                      >
                        <Plus className="size-4" strokeWidth={2} />
                        {t("profile.addExperience")}
                      </button>
                    </div>
                    <FieldError errors={experienceFieldErrors} />
                    {experienceEntries.length > 0 ? (
                      <div className="space-y-4">
                        {experienceEntries.map(renderExperienceEntry)}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          {/* Links */}
          {hasAnyProfileLink(applicationConfig.profileLinks) ? (
            <section
              className={cn("space-y-4", reveal)}
              style={{ animationDelay: "240ms" }}
            >
              <div className="border-b border-zinc-200 pb-2.5 dark:border-zinc-800">
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  {t("sections.links")}
                </h2>
              </div>

              {!showLinks &&
              !hasRequiredProfileLink(applicationConfig.profileLinks) ? (
                <button
                  type="button"
                  onClick={() => setShowLinks(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 px-3.5 py-2 text-sm font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-zinc-600 dark:hover:bg-zinc-800/50"
                >
                  <Plus className="size-4" strokeWidth={2} />
                  {t("links.add")}
                </button>
              ) : (
                <div className="space-y-4">
                  {applicationConfig.profileLinks.linkedin.enabled ? (
                    <label className="block">
                      <FieldLabel
                        ashby
                        required={
                          applicationConfig.profileLinks.linkedin.required
                        }
                      >
                        LinkedIn
                      </FieldLabel>
                      <p className={hintClass}>
                        {t("links.linkedinExample")}
                      </p>
                      <div className="relative mt-1.5">
                        <InputIcon>
                          <LinkedInIcon className="size-4" />
                        </InputIcon>
                        <input
                          name="linkedinUrl"
                          type="text"
                          autoComplete="url"
                          value={fields.linkedinUrl}
                          onChange={(event) =>
                            updateField("linkedinUrl", event.target.value)
                          }
                          placeholder={t("common.typeHere")}
                          className={`${input} ${inputIconClass}`}
                        />
                      </div>
                      <FieldError
                        errors={mergeErrors(
                          fieldErrorsFor(state, "linkedinUrl"),
                          clientFieldErrors.linkedinUrl,
                        )}
                      />
                      {fromResumeNote("linkedinUrl")}
                    </label>
                  ) : null}
                  {applicationConfig.profileLinks.github.enabled ? (
                    <label className="block">
                      <FieldLabel
                        ashby
                        required={
                          applicationConfig.profileLinks.github.required
                        }
                      >
                        GitHub
                      </FieldLabel>
                      <p className={hintClass}>{t("links.githubExample")}</p>
                      <div className="relative mt-1.5">
                        <InputIcon>
                          <GitHubIcon className="size-4" />
                        </InputIcon>
                        <input
                          name="githubUrl"
                          type="text"
                          autoComplete="url"
                          value={fields.githubUrl}
                          onChange={(event) =>
                            updateField("githubUrl", event.target.value)
                          }
                          placeholder={t("common.typeHere")}
                          className={`${input} ${inputIconClass}`}
                        />
                      </div>
                      <FieldError
                        errors={mergeErrors(
                          fieldErrorsFor(state, "githubUrl"),
                          clientFieldErrors.githubUrl,
                        )}
                      />
                      {fromResumeNote("githubUrl")}
                    </label>
                  ) : null}
                  {applicationConfig.profileLinks.website.enabled ? (
                    <label className="block">
                      <FieldLabel
                        ashby
                        required={
                          applicationConfig.profileLinks.website.required
                        }
                      >
                        {t("links.portfolio")}
                      </FieldLabel>
                      <p className={hintClass}>{t("links.websiteExample")}</p>
                      <div className="relative mt-1.5">
                        <InputIcon>
                          <Globe className="size-4" strokeWidth={1.8} />
                        </InputIcon>
                        <input
                          name="websiteUrl"
                          type="text"
                          autoComplete="url"
                          value={fields.websiteUrl}
                          onChange={(event) =>
                            updateField("websiteUrl", event.target.value)
                          }
                          placeholder={t("common.typeHere")}
                          className={`${input} ${inputIconClass}`}
                        />
                      </div>
                      <FieldError
                        errors={mergeErrors(
                          fieldErrorsFor(state, "websiteUrl"),
                          clientFieldErrors.websiteUrl,
                        )}
                      />
                      {fromResumeNote("websiteUrl")}
                    </label>
                  ) : null}
                </div>
              )}
            </section>
          ) : null}

          {/* Additional information */}
          {showCoverLetter || applicationConfig.questions.length > 0 ? (
            <section
              className={cn("space-y-5", reveal)}
              style={{ animationDelay: "320ms" }}
            >
              <div className="border-b border-zinc-200 pb-2.5 dark:border-zinc-800">
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  {t("sections.additionalInfo")}
                </h2>
              </div>
              <div className="space-y-5">
                {showCoverLetter ? (
                  <label className="block">
                    <FieldLabel
                      ashby
                      required={isFieldRequired(
                        applicationConfig.sections.details.coverLetter,
                      )}
                    >
                      {t("coverLetter.label")}
                    </FieldLabel>
                    <textarea
                      name="coverLetter"
                      rows={5}
                      value={answers.coverLetter ?? ""}
                      onChange={(event) =>
                        updateAnswer("coverLetter", event.target.value)
                      }
                      placeholder={t("coverLetter.placeholder")}
                      className={`${textarea} mt-1.5`}
                    />
                    <FieldError errors={mergeErrors(fieldErrorsFor(state, "coverLetter"), clientFieldErrors.coverLetter)} />
                  </label>
                ) : null}
                {applicationConfig.questions.map((question) => {
                  if (question.type === "info") {
                    return (
                      <aside key={question.id} className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
                        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{question.label}</h3>
                        <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">{question.description}</p>
                      </aside>
                    );
                  }
                  const yesNo = isYesNoQuestion(question);
                  return (
                    <div key={question.id} className="block">
                      <label className="block">
                        <FieldLabel ashby required={question.required}>
                          {question.label}
                        </FieldLabel>
                      </label>
                      {question.description ? (
                        <p className={hintClass}>{question.description}</p>
                      ) : null}
                      {!yesNo && question.placeholder ? (
                        <p className={hintClass}>
                          {t("questions.example", { example: question.placeholder })}
                        </p>
                      ) : null}
                      {question.type === "textarea" ? (
                        <textarea
                          name={question.id}
                          rows={5}
                          value={answers[question.id] ?? ""}
                          onChange={(event) =>
                            updateAnswer(question.id, event.target.value)
                          }
                          placeholder={t("common.typeHere")}
                          className={`${textarea} mt-1.5`}
                        />
                      ) : null}
                      {question.type === "text" ? (
                        <input
                          name={question.id}
                          type="text"
                          value={answers[question.id] ?? ""}
                          onChange={(event) =>
                            updateAnswer(question.id, event.target.value)
                          }
                          placeholder={t("common.typeHere")}
                          className={`${input} mt-1.5`}
                        />
                      ) : null}
                      {question.type === "url" ? (
                        <input
                          name={question.id}
                          type="url"
                          value={answers[question.id] ?? ""}
                          onChange={(event) =>
                            updateAnswer(question.id, event.target.value)
                          }
                          placeholder={t("common.typeHere")}
                          className={`${input} mt-1.5`}
                        />
                      ) : null}
                      {question.type === "select" && yesNo && !question.optionDescriptions?.some(Boolean) ? (
                        <YesNoToggle
                          name={question.id}
                          value={answers[question.id] ?? ""}
                          onChange={(next) => updateAnswer(question.id, next)}
                        />
                      ) : null}
                      {question.type === "select" && (!yesNo || question.optionDescriptions?.some(Boolean)) ? (
                        question.optionDescriptions?.some(Boolean) ? (
                          <fieldset className="mt-2 space-y-2">
                            <legend className="sr-only">{question.label}</legend>
                            {question.options?.map((option, optionIndex) => (
                              <label key={option} className="flex cursor-pointer items-start gap-3 rounded-md border border-zinc-200 p-3 dark:border-zinc-700">
                                <input
                                  type="radio"
                                  name={question.id}
                                  value={option}
                                  checked={answers[question.id] === option}
                                  onChange={() => updateAnswer(question.id, option)}
                                  className="mt-1 accent-[var(--board-primary)]"
                                />
                                <span>
                                  <span className="block text-sm font-medium">{option}</span>
                                  {question.optionDescriptions?.[optionIndex] ? (
                                    <span className="mt-0.5 block text-sm text-zinc-500 dark:text-zinc-400">{question.optionDescriptions[optionIndex]}</span>
                                  ) : null}
                                </span>
                              </label>
                            ))}
                          </fieldset>
                        ) : <select
                          name={question.id}
                          value={answers[question.id] ?? ""}
                          onChange={(event) =>
                            updateAnswer(question.id, event.target.value)
                          }
                          className={`${input} mt-1.5`}
                        >
                          <option value="">
                            {question.placeholder ?? t("common.select")}
                          </option>
                          {question.options?.map((option) => (
                            <option key={option} value={option}>
                              {option}
                            </option>
                          ))}
                        </select>
                      ) : null}
                      {question.type === "consent" ? (
                        <fieldset className="mt-3 space-y-2">
                          <legend className="sr-only">{question.label}</legend>
                          {(["agree", "disagree"] as const).map((value) => (
                            <label key={value} className="flex cursor-pointer items-center gap-3 rounded-md border border-zinc-200 px-3 py-2.5 text-sm dark:border-zinc-700">
                              <input
                                type="radio"
                                name={question.id}
                                value={value}
                                checked={answers[question.id] === value}
                                onChange={() => updateAnswer(question.id, value)}
                                className="accent-[var(--board-primary)]"
                              />
                              {value === "agree"
                                ? question.agreeLabel ?? t("questions.agree")
                                : question.disagreeLabel ?? t("questions.disagree")}
                            </label>
                          ))}
                        </fieldset>
                      ) : null}
                      {question.minLength ? (
                        <p className={hintClass}>
                          {t("questions.minLength", { count: question.minLength })}
                        </p>
                      ) : null}
                      <FieldError
                        errors={mergeErrors(
                          questionErrorsFor(state, question.id),
                          clientQuestionErrors[question.id],
                        )}
                      />
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          {selfIdForm ? (
            <SelfIdentificationFields
              form={selfIdForm}
              companyName={companyName}
              errors={{ ...(state.selfIdErrors ?? {}), ...selfIdErrors }}
              onChange={(field) =>
                setSelfIdErrors((current) => {
                  if (!(field in current)) return current;
                  const next = { ...current };
                  delete next[field];
                  return next;
                })
              }
              flat={true}
              cardClassName={""}
              inputClassName={input}
            />
          ) : null}

          <HiringNotices notices={notices} accommodationContact={accommodationContact} />

          {captchaSiteKey ? (
            <div className="flex justify-center">
              <CaptchaWidget provider={captchaProvider} siteKey={captchaSiteKey} resetKey={captchaResetKey} />
            </div>
          ) : null}

          {showConsentCheckbox ? (
            <ConsentCheckbox
              checked={consentGiven}
              onCheckedChange={setConsentGiven}
              onErrorClear={() => setConsentError(null)}
              consentText={consentText}
              privacyPolicyUrl={privacyPolicyUrl}
              error={consentError}
            />
          ) : (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {t("consent.notice")}
            </p>
          )}

          {submitExtras}

          <button
            type="submit"
            disabled={isSubmitting}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg text-sm font-semibold text-[var(--board-primary-contrast)] transition-transform duration-150 hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
            style={{ backgroundColor: "var(--board-primary)" }}
          >
            {isSubmittingForm || isPending ? (
              <svg
                className="size-4 animate-spin"
                viewBox="0 0 24 24"
                fill="none"
              >
                <circle
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="3"
                  opacity="0.2"
                />
                <path
                  d="M12 2a10 10 0 0 1 10 10"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
              </svg>
            ) : null}
            {isSubmittingForm
              ? t("submit.uploading")
              : isPending
                ? t("submit.submitting")
                : t("submit.submit")}
            {!isSubmittingForm && !isPending ? (
              <Send className="size-4" strokeWidth={2} />
            ) : null}
          </button>
        </>
      ) : (
        /* ────────────────────────── Default variant ────────────────────────── */
        <>
          {showResume ? (
            <div className={card}>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.08em] text-zinc-900 dark:text-zinc-100">
                    {t("resume.heading")}
                    {applicationConfig.resumeRequired ? <span className={requiredMarkClass}>*</span> : null}
                  </p>
                  <p className="mt-1.5 max-w-md text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {t("resume.defaultHint")}
                  </p>
                </div>
                {reusedResume ? null : resumeFile ? (
                  <label
                    htmlFor="resumeFile"
                    className={`inline-flex h-10 shrink-0 cursor-pointer items-center justify-center ${rBtn} border border-zinc-200 bg-white px-5 text-sm font-medium text-zinc-700 transition hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-zinc-500`}
                  >
                    {t("resume.replaceFile")}
                  </label>
                ) : (
                  <label
                    htmlFor="resumeFile"
                    className={`inline-flex h-10 shrink-0 cursor-pointer items-center justify-center ${rBtn} px-5 text-sm font-medium text-[var(--board-primary-contrast)] transition hover:brightness-110`}
                    style={{ backgroundColor: "var(--board-primary)" }}
                  >
                    {t("resume.uploadResume")}
                  </label>
                )}
              </div>
              {reusedResume ? (
                <ProfileResume
                  resume={reusedResume}
                  required={applicationConfig.resumeRequired}
                  onSkip={() => setSkipProfileResume(true)}
                />
              ) : resumeFile ? (
                <p className="mt-3 flex items-center gap-2 text-sm font-medium text-foreground">
                  <span
                    className="inline-flex size-5 items-center justify-center rounded-full text-[var(--board-primary-contrast)]"
                    style={{ backgroundColor: "var(--board-primary)" }}
                    aria-hidden
                  >
                    <Check className="size-3" strokeWidth={3} />
                  </span>
                  {t("resume.uploaded", {
                    name: resumeFile.name,
                    size: formatFileSize(resumeFile.size),
                  })}
                </p>
              ) : (
                <label
                  htmlFor="resumeFile"
                  onDragOver={handleDragOver}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                  className={cn(
                    "group mt-4 flex cursor-pointer flex-col items-center border border-dashed bg-zinc-50/50 px-6 py-8 text-center transition hover:bg-zinc-50 dark:bg-zinc-800/30 dark:hover:bg-zinc-800/50", rInner,
                    isDragging
                      ? "border-[color:var(--board-primary)] bg-[color:var(--board-primary)]/5"
                      : "border-zinc-300 hover:border-zinc-400 dark:border-zinc-700 dark:hover:border-zinc-500",
                  )}
                >
                  <span
                    className="mb-3 flex size-11 items-center justify-center rounded-full transition-transform duration-150 group-hover:-translate-y-0.5 motion-reduce:transform-none"
                    style={{
                      backgroundColor:
                        "color-mix(in srgb, var(--board-primary) 14%, transparent)",
                      color: "var(--board-primary)",
                    }}
                    aria-hidden
                  >
                    <UploadCloud className="size-5" strokeWidth={1.8} />
                  </span>
                  <p className="text-sm text-zinc-700 dark:text-zinc-300">
                    {isDragging
                      ? t.rich("resume.dropDefaultActive", {
                          accent: (chunks) => dropAccent(chunks, "font-medium"),
                        })
                      : t.rich("resume.dropDefault", {
                          accent: (chunks) => dropAccent(chunks, "font-medium"),
                        })}
                  </p>
                  <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">
                    {t("resume.formats")}
                  </p>
                </label>
              )}
              {portal?.resume && !reusedResume ? (
                <ProfileResume
                  resume={portal.resume}
                  replaced={Boolean(resumeFile)}
                  onUse={() => {
                    void handleResumeChange(null);
                    setSkipProfileResume(false);
                  }}
                />
              ) : null}
              {resumeStatus}
            </div>
          ) : null}

          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            <span className={requiredMarkClass}>*</span> {t("common.requiredFields")}
          </p>

          <section className={card}>
            <div className="flex items-center justify-between border-b border-zinc-100 pb-4 dark:border-zinc-800">
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                {t("sections.personalInfo")}
              </h2>
              <button
                type="button"
                onClick={clearPersonalInfo}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 transition hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                <TrashIcon className="size-3.5" />
                {t("actions.clear")}
              </button>
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <label className="block">
                <FieldLabel required>{t("common.firstName")}</FieldLabel>
                <input
                  name="firstName"
                  type="text"
                  autoComplete="given-name"
                  value={fields.firstName}
                  onChange={(event) =>
                    updateField("firstName", event.target.value)
                  }
                  className={`${input} mt-1.5`}
                />
                <FieldError errors={mergeErrors(fieldErrorsFor(state, "firstName"), clientFieldErrors.firstName)} />
                {fromResumeNote("firstName")}
              </label>

              <label className="block">
                <FieldLabel required>{t("common.lastName")}</FieldLabel>
                <input
                  name="lastName"
                  type="text"
                  autoComplete="family-name"
                  value={fields.lastName}
                  onChange={(event) =>
                    updateField("lastName", event.target.value)
                  }
                  className={`${input} mt-1.5`}
                />
                <FieldError errors={mergeErrors(fieldErrorsFor(state, "lastName"), clientFieldErrors.lastName)} />
                {fromResumeNote("lastName")}
              </label>
            </div>

            <label className="mt-4 block">
              <FieldLabel required>{t("common.email")}</FieldLabel>
              <input
                name="email"
                type="email"
                autoComplete="email"
                value={fields.email}
                onChange={(event) => updateField("email", event.target.value)}
                readOnly={Boolean(portal)}
                aria-describedby={portal ? "portal-email-hint" : undefined}
                className={cn(input, "mt-1.5", portal && "bg-muted text-muted-foreground")}
              />
              {portal ? (
                <span id="portal-email-hint" className={`${hintClass} block`}>
                  {tProfile("emailFixed")}
                </span>
              ) : null}
              <FieldError errors={mergeErrors(fieldErrorsFor(state, "email"), clientFieldErrors.email)} />
              {fromResumeNote("email")}
            </label>

            {showPhoto ? (
              <div className="mt-4 block">
                <FieldLabel
                  required={isFieldRequired(
                    applicationConfig.sections.personal.photo,
                  )}
                >
                  {t("photo.label")}
                </FieldLabel>
                <label
                  htmlFor="photoFile"
                  className={`mt-1.5 flex cursor-pointer items-center justify-between ${rInnerLg} border border-dashed border-input px-4 py-3 text-sm text-foreground transition hover:border-ring hover:bg-muted`}
                >
                  <span>
                    {photoFile
                      ? photoFile.name
                      : reusedPhoto
                        ? tProfile("photo")
                        : t("photo.uploadPlaceholder")}
                  </span>
                  <span className="text-xs text-muted-foreground">PNG, JPG, WEBP</span>
                </label>
                {photoStatus}
              </div>
            ) : null}

            {showPhone ? (
              <label className="mt-4 block">
                <FieldLabel required={isFieldRequired(applicationConfig.sections.personal.phone)}>{t("common.phone")}</FieldLabel>
                <PhoneInput
                  name="phone"
                  autoComplete="tel"
                  value={fields.phone}
                  onChange={(v) => updateField("phone", v)}
                  defaultCountry={phoneCountry}
                  className="mt-1.5"
                />
                <p className={hintClass}>
                  {t("common.phoneHint")}
                </p>
                <FieldError errors={mergeErrors(fieldErrorsFor(state, "phone"), clientFieldErrors.phone)} />
                {fromResumeNote("phone")}
              </label>
            ) : null}

            {showAddress ? (
              <label className="mt-4 block">
                <FieldLabel
                  required={isFieldRequired(
                    applicationConfig.sections.personal.address,
                  )}
                >
                  {t("common.address")}
                </FieldLabel>
                <input
                  name="address"
                  type="text"
                  autoComplete="street-address"
                  value={fields.address}
                  onChange={(event) =>
                    updateField("address", event.target.value)
                  }
                  placeholder={t("common.addressPlaceholder")}
                  className={`${input} mt-1.5`}
                />
                <p className={hintClass}>
                  {t("common.addressHint")}
                </p>
                <FieldError errors={mergeErrors(fieldErrorsFor(state, "address"), clientFieldErrors.address)} />
                {fromResumeNote("address")}
              </label>
            ) : null}

            {showHeadline ? (
              <label className="mt-4 block">
                <FieldLabel
                  required={isFieldRequired(
                    applicationConfig.sections.personal.headline,
                  )}
                >
                  {t("common.headline")}
                </FieldLabel>
                <input
                  name="headline"
                  type="text"
                  value={fields.headline}
                  onChange={(event) =>
                    updateField("headline", event.target.value)
                  }
                  placeholder={t("common.headlinePlaceholder")}
                  className={`${input} mt-1.5`}
                />
                <FieldError errors={mergeErrors(fieldErrorsFor(state, "headline"), clientFieldErrors.headline)} />
                {fromResumeNote("headline")}
              </label>
            ) : null}

            {hasAnyProfileLink(applicationConfig.profileLinks) ? (
              <div className="mt-5">
                {!showLinks &&
                !hasRequiredProfileLink(applicationConfig.profileLinks) ? (
                  <button
                    type="button"
                    onClick={() => setShowLinks(true)}
                    className={`inline-flex items-center gap-1.5 ${rBtnLg} border border-zinc-200 px-3.5 py-2 text-sm font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-zinc-600 dark:hover:bg-zinc-800/50`}
                  >
                    <Plus className="size-4" strokeWidth={2} />
                    {t("links.add")}
                  </button>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-3">
                    {applicationConfig.profileLinks.linkedin.enabled ? (
                      <label className="block">
                        <FieldLabel
                          required={
                            applicationConfig.profileLinks.linkedin.required
                          }
                        >
                          LinkedIn
                        </FieldLabel>
                        <div className="relative mt-1.5">
                          <InputIcon>
                            <LinkedInIcon className="size-4" />
                          </InputIcon>
                          <input
                            name="linkedinUrl"
                            type="text"
                            autoComplete="url"
                            value={fields.linkedinUrl}
                            onChange={(event) =>
                              updateField("linkedinUrl", event.target.value)
                            }
                            placeholder={t("links.linkedinPlaceholder")}
                            className={`${input} ${inputIconClass}`}
                          />
                        </div>
                        <FieldError
                          errors={mergeErrors(
                            fieldErrorsFor(state, "linkedinUrl"),
                            clientFieldErrors.linkedinUrl,
                          )}
                        />
                        {fromResumeNote("linkedinUrl")}
                      </label>
                    ) : null}
                    {applicationConfig.profileLinks.github.enabled ? (
                      <label className="block">
                        <FieldLabel
                          required={
                            applicationConfig.profileLinks.github.required
                          }
                        >
                          GitHub
                        </FieldLabel>
                        <div className="relative mt-1.5">
                          <InputIcon>
                            <GitHubIcon className="size-4" />
                          </InputIcon>
                          <input
                            name="githubUrl"
                            type="text"
                            autoComplete="url"
                            value={fields.githubUrl}
                            onChange={(event) =>
                              updateField("githubUrl", event.target.value)
                            }
                            placeholder={t("links.githubPlaceholder")}
                            className={`${input} ${inputIconClass}`}
                          />
                        </div>
                        <FieldError
                          errors={mergeErrors(
                            fieldErrorsFor(state, "githubUrl"),
                            clientFieldErrors.githubUrl,
                          )}
                        />
                        {fromResumeNote("githubUrl")}
                      </label>
                    ) : null}
                    {applicationConfig.profileLinks.website.enabled ? (
                      <label className="block">
                        <FieldLabel
                          required={
                            applicationConfig.profileLinks.website.required
                          }
                        >
                          {t("links.website")}
                        </FieldLabel>
                        <div className="relative mt-1.5">
                          <InputIcon>
                            <Globe className="size-4" strokeWidth={1.8} />
                          </InputIcon>
                          <input
                            name="websiteUrl"
                            type="text"
                            autoComplete="url"
                            value={fields.websiteUrl}
                            onChange={(event) =>
                              updateField("websiteUrl", event.target.value)
                            }
                            placeholder={t("links.websitePlaceholder")}
                            className={`${input} ${inputIconClass}`}
                          />
                        </div>
                        <FieldError
                          errors={mergeErrors(
                            fieldErrorsFor(state, "websiteUrl"),
                            clientFieldErrors.websiteUrl,
                          )}
                        />
                        {fromResumeNote("websiteUrl")}
                      </label>
                    ) : null}
                  </div>
                )}
              </div>
            ) : null}
          </section>

          {profileSectionEnabled ? (
            <section className={card}>
              <div className="border-b border-zinc-100 pb-4 dark:border-zinc-800">
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  {t("sections.profile")}
                </h2>
              </div>
              <div className="mt-5 space-y-5">
                {showEducation ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                          {t("profile.education")}
                          {isFieldRequired(
                            applicationConfig.sections.profile.education,
                          ) ? (
                            <span className={requiredMarkClass}>*</span>
                          ) : null}
                        </p>
                        <p className={hintClass}>
                          {t("profile.educationHint")}
                        </p>
                      </div>
                      <button
                        id="education-add-button"
                        name="educationEntries"
                        type="button"
                        onClick={addEducationEntry}
                        className={secondaryButtonClass}
                      >
                        <Plus className="size-4" strokeWidth={2} />
                        {t("profile.addEducation")}
                      </button>
                    </div>
                    <FieldError errors={educationFieldErrors} />
                    {educationEntries.length > 0 ? (
                      <div className="space-y-4">
                        {educationEntries.map(renderEducationEntry)}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {showExperience ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                          {t("profile.experience")}
                          {isFieldRequired(
                            applicationConfig.sections.profile.experience,
                          ) ? (
                            <span className={requiredMarkClass}>*</span>
                          ) : null}
                        </p>
                        <p className={hintClass}>
                          {t("profile.experienceHint")}
                        </p>
                      </div>
                      <button
                        id="experience-add-button"
                        name="experienceEntries"
                        type="button"
                        onClick={addExperienceEntry}
                        className={secondaryButtonClass}
                      >
                        <Plus className="size-4" strokeWidth={2} />
                        {t("profile.addExperience")}
                      </button>
                    </div>
                    <FieldError errors={experienceFieldErrors} />
                    {experienceEntries.length > 0 ? (
                      <div className="space-y-4">
                        {experienceEntries.map(renderExperienceEntry)}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          {showCoverLetter || applicationConfig.questions.length > 0 ? (
            <section className={card}>
              <div className="border-b border-zinc-100 pb-4 dark:border-zinc-800">
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  {t("sections.details")}
                </h2>
              </div>
              <div className="mt-5 space-y-5">
                {showCoverLetter ? (
                  <label className="block">
                    <FieldLabel
                      required={isFieldRequired(
                        applicationConfig.sections.details.coverLetter,
                      )}
                    >
                      {t("coverLetter.label")}
                    </FieldLabel>
                    <textarea
                      name="coverLetter"
                      rows={5}
                      value={answers.coverLetter ?? ""}
                      onChange={(event) =>
                        updateAnswer("coverLetter", event.target.value)
                      }
                      placeholder={t("coverLetter.placeholder")}
                      className={`${textarea} mt-1.5`}
                    />
                    <FieldError errors={mergeErrors(fieldErrorsFor(state, "coverLetter"), clientFieldErrors.coverLetter)} />
                  </label>
                ) : null}
                {applicationConfig.questions.map((question) => question.type === "info" ? (
                  <aside key={question.id} className={`${rInnerLg} border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900/60`}>
                    <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{question.label}</h3>
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">{question.description}</p>
                  </aside>
                ) : <div key={question.id} className="block">
                  <div>
                    <FieldLabel required={question.required}>
                      {question.label}
                    </FieldLabel>
                  </div>
                  {question.description ? <p className={hintClass}>{question.description}</p> : null}
                    {question.type === "textarea" ? (
                      <textarea
                        name={question.id}
                        rows={5}
                        value={answers[question.id] ?? ""}
                        onChange={(event) =>
                          updateAnswer(question.id, event.target.value)
                        }
                        placeholder={question.placeholder}
                        className={`${textarea} mt-1.5`}
                      />
                    ) : null}
                    {question.type === "text" ? (
                      <input
                        name={question.id}
                        type="text"
                        value={answers[question.id] ?? ""}
                        onChange={(event) =>
                          updateAnswer(question.id, event.target.value)
                        }
                        placeholder={question.placeholder}
                        className={`${input} mt-1.5`}
                      />
                    ) : null}
                    {question.type === "url" ? (
                      <input
                        name={question.id}
                        type="url"
                        value={answers[question.id] ?? ""}
                        onChange={(event) =>
                          updateAnswer(question.id, event.target.value)
                        }
                        placeholder={question.placeholder ?? t("questions.urlPlaceholder")}
                        className={`${input} mt-1.5`}
                      />
                    ) : null}
                    {question.type === "select" ? (
                      question.optionDescriptions?.some(Boolean) ? (
                        <fieldset className="mt-2 space-y-2">
                          <legend className="sr-only">{question.label}</legend>
                          {question.options?.map((option, optionIndex) => (
                            <label key={option} className={`flex cursor-pointer items-start gap-3 ${rInner} border border-zinc-200 p-3 dark:border-zinc-700`}>
                              <input
                                type="radio"
                                name={question.id}
                                value={option}
                                checked={answers[question.id] === option}
                                onChange={() => updateAnswer(question.id, option)}
                                className="mt-1 accent-[var(--board-primary)]"
                              />
                              <span>
                                <span className="block text-sm font-medium">{option}</span>
                                {question.optionDescriptions?.[optionIndex] ? <span className="mt-0.5 block text-sm text-zinc-500 dark:text-zinc-400">{question.optionDescriptions[optionIndex]}</span> : null}
                              </span>
                            </label>
                          ))}
                        </fieldset>
                      ) : <select
                        name={question.id}
                        value={answers[question.id] ?? ""}
                        onChange={(event) =>
                          updateAnswer(question.id, event.target.value)
                        }
                        className={`${input} mt-1.5`}
                      >
                        <option value="">
                          {question.placeholder ?? t("common.select")}
                        </option>
                        {question.options?.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    ) : null}
                    {question.type === "consent" ? (
                      <fieldset className="mt-3 space-y-2">
                        <legend className="sr-only">{question.label}</legend>
                        {(["agree", "disagree"] as const).map((value) => (
                          <label key={value} className={`flex cursor-pointer items-center gap-3 ${rInner} border border-zinc-200 px-3 py-2.5 text-sm dark:border-zinc-700`}>
                            <input
                              type="radio"
                              name={question.id}
                              value={value}
                              checked={answers[question.id] === value}
                              onChange={() => updateAnswer(question.id, value)}
                              className="accent-[var(--board-primary)]"
                            />
                            {value === "agree" ? question.agreeLabel ?? t("questions.agree") : question.disagreeLabel ?? t("questions.disagree")}
                          </label>
                        ))}
                      </fieldset>
                    ) : null}
                    {question.minLength ? (
                      <p className={hintClass}>
                        {t("questions.minLength", { count: question.minLength })}
                      </p>
                    ) : null}
                    <FieldError
                      errors={mergeErrors(
                        questionErrorsFor(state, question.id),
                        clientQuestionErrors[question.id],
                      )}
                    />
                </div>)}
              </div>
            </section>
          ) : null}

          {selfIdForm ? (
            <SelfIdentificationFields
              form={selfIdForm}
              companyName={companyName}
              errors={{ ...(state.selfIdErrors ?? {}), ...selfIdErrors }}
              onChange={(field) =>
                setSelfIdErrors((current) => {
                  if (!(field in current)) return current;
                  const next = { ...current };
                  delete next[field];
                  return next;
                })
              }
              flat={false}
              cardClassName={card}
              inputClassName={input}
            />
          ) : null}

          <HiringNotices notices={notices} accommodationContact={accommodationContact} />

          {captchaSiteKey ? (
            <div className="flex justify-center">
              <CaptchaWidget provider={captchaProvider} siteKey={captchaSiteKey} resetKey={captchaResetKey} />
            </div>
          ) : null}

          {showConsentCheckbox ? (
            <ConsentCheckbox
              checked={consentGiven}
              onCheckedChange={setConsentGiven}
              onErrorClear={() => setConsentError(null)}
              consentText={consentText}
              privacyPolicyUrl={privacyPolicyUrl}
              error={consentError}
            />
          ) : (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {t("consent.notice")}
            </p>
          )}

          {submitExtras}

          <Button
            type="submit"
            disabled={isSubmitting}
            className={cn("w-full", isPlayful && rBtn)}
            size="lg"
            style={{
              backgroundColor: "var(--board-primary)",
              color: "var(--board-primary-contrast)",
            }}
          >
            {isSubmittingForm
              ? t("submit.uploading")
              : isPending
                ? t("submit.submitting")
                : t("submit.submit")}
          </Button>
        </>
      )}
      <RequiredFooter aboveTabBar={Boolean(portal)} count={missing.length} onNext={() => focusField(missing[0]!.target)} />
    </form>
  );
}
