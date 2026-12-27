import "server-only";

import { z } from "zod";

/**
 * What a person must look like to be imported. Error messages are ids under
 * `server.candidates.validation`.
 */

const optionalText = z
  .string()
  .trim()
  .transform((value) => (value.length > 0 ? value : null));

const optionalImportedText = z
  .string()
  .optional()
  .transform((value) => value?.trim() || null);

function jsonList<T>(accept: (entry: unknown) => entry is T) {
  return z
    .string()
    .optional()
    .transform((value): T[] => {
      try {
        const parsed: unknown = JSON.parse(value ?? "[]");
        return Array.isArray(parsed) ? parsed.filter(accept).slice(0, 100) : [];
      } catch {
        return [];
      }
    });
}

const record = (entry: unknown, keys: string[]) =>
  typeof entry === "object" && entry !== null && keys.every((key) => typeof (entry as Record<string, unknown>)[key] === "string");

type Education = { id: string; school: string; degree: string | null; field: string | null; startDate: string | null; endDate: string | null; description: string | null };
type Experience = { id: string; company: string; title: string; startDate: string | null; endDate: string | null; current: boolean | null; location: string | null; description: string | null };

const optionalProfileUrl = z.string().transform((value) => {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return URL.canParse(withProtocol) ? withProtocol : null;
});

export const importRowSchema = z.object({
  firstName: z.string().trim().min(1, "firstNameRequired"),
  lastName: z.string().trim().min(1, "lastNameRequired"),
  email: z
    .string()
    .trim()
    .email("invalidEmailAddress")
    .transform((value) => value.toLowerCase()),
  phone: optionalText,
  location: optionalText,
  linkedinUrl: optionalProfileUrl,
  githubUrl: optionalProfileUrl,
  websiteUrl: optionalProfileUrl,
  headline: optionalText,
  summary: optionalImportedText,
  skills: jsonList((entry): entry is string => typeof entry === "string").transform((list) =>
    list.map((item) => item.trim()).filter(Boolean),
  ),
  educationEntries: jsonList((entry): entry is Education => record(entry, ["id", "school"])),
  experienceEntries: jsonList((entry): entry is Experience => record(entry, ["id", "company", "title"])),
});

export type ImportValues = z.infer<typeof importRowSchema>;

export const INVALID_ROW_CODES: readonly string[] = [
  "firstNameRequired",
  "lastNameRequired",
  "invalidEmailAddress",
  "invalidRow",
  "unreadable",
];
