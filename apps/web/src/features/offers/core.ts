import "server-only";

import { createHash } from "node:crypto";

import { and, eq, isNull } from "drizzle-orm";

import { candidates, db, organization, workspaceSettings } from "@harly/db";

import {
  calendarDayInTimeZone,
  resolveOfferTimeZone,
  startDayOf,
} from "./dates";

/** Offer terms shared by the server-action and REST API layers. Keeping the
 *  validation here prevents the two layers from drifting (they had already
 *  diverged). `expiresAt` is the respond-by deadline the candidate sees. */
export type OfferTerms = {
  salaryAmount: number | null;
  currency: string | null;
  salaryPeriod: "annual" | "monthly" | null;
  startDate: Date | null;
  expiresAt: Date | null;
};

/** JSON-safe immutable terms captured when a send is requested. */
export type OfferTermsSnapshot = OfferTerms & {
  title: string;
  equity: string | null;
  notes: string | null;
};

export type SerializedOfferTermsSnapshot = Omit<
  OfferTermsSnapshot,
  "startDate" | "expiresAt"
> & {
  startDate: string | null;
  expiresAt: string | null;
};

export function snapshotOfferTerms(input: {
  title: string;
  salaryAmount: number | null;
  currency: string | null;
  salaryPeriod: "annual" | "monthly" | null;
  equity: string | null;
  startDate: Date | null;
  expiresAt: Date | null;
  notes: string | null;
}): OfferTermsSnapshot {
  return {
    title: input.title,
    salaryAmount: input.salaryAmount,
    currency: input.currency,
    salaryPeriod: input.salaryPeriod,
    equity: input.equity,
    startDate: input.startDate,
    expiresAt: input.expiresAt,
    notes: input.notes,
  };
}

export function serializeOfferTermsSnapshot(
  snapshot: OfferTermsSnapshot,
): SerializedOfferTermsSnapshot {
  return {
    ...snapshot,
    startDate: snapshot.startDate?.toISOString() ?? null,
    expiresAt: snapshot.expiresAt?.toISOString() ?? null,
  };
}

export function parseOfferTermsSnapshot(
  value: unknown,
): OfferTermsSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<SerializedOfferTermsSnapshot>;
  if (
    typeof candidate.title !== "string" ||
    (candidate.startDate !== null && typeof candidate.startDate !== "string") ||
    (candidate.expiresAt !== null && typeof candidate.expiresAt !== "string")
  ) {
    return null;
  }
  const startDate = candidate.startDate ? new Date(candidate.startDate) : null;
  const expiresAt = candidate.expiresAt ? new Date(candidate.expiresAt) : null;
  if (
    (startDate && Number.isNaN(startDate.getTime())) ||
    (expiresAt && Number.isNaN(expiresAt.getTime()))
  ) {
    return null;
  }
  return {
    title: candidate.title,
    salaryAmount: candidate.salaryAmount ?? null,
    currency: candidate.currency ?? null,
    salaryPeriod: candidate.salaryPeriod ?? null,
    equity: candidate.equity ?? null,
    startDate,
    expiresAt,
    notes: candidate.notes ?? null,
  };
}

function sameDate(left: Date | null, right: Date | null) {
  return left?.getTime() === right?.getTime();
}

/** Compare the mutable offer row to the frozen terms in an outbox payload. */
export function offerMatchesTerms(
  offer: OfferTermsSnapshot,
  snapshot: OfferTermsSnapshot,
): boolean {
  return (
    offer.title === snapshot.title &&
    offer.salaryAmount === snapshot.salaryAmount &&
    offer.currency === snapshot.currency &&
    offer.salaryPeriod === snapshot.salaryPeriod &&
    offer.equity === snapshot.equity &&
    sameDate(offer.startDate, snapshot.startDate) &&
    sameDate(offer.expiresAt, snapshot.expiresAt) &&
    offer.notes === snapshot.notes
  );
}

export type TermsViolationCode =
  | "respondByAfterStart"
  | "respondByInPast"
  | "currencyInvalid"
  | "currencyNeedsSalary";

export type TermsViolation = {
  ok: false;
  /** Stable code for callers that show their own translated copy. */
  code: TermsViolationCode;
  /** English copy for API consumers. */
  message: string;
};
export type TermsOk = { ok: true };
export type TermsResult = TermsOk | TermsViolation;

let isoCurrencies: Set<string> | null = null;

/** Whether `code` is an ISO 4217 currency code known to the runtime. */
export function isIsoCurrencyCode(code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  isoCurrencies ??= new Set(Intl.supportedValuesOf("currency"));
  return isoCurrencies.has(code);
}

/** Trim and upper-case a currency code; null for blank input. */
export function normalizeCurrencyCode(value: string | null): string | null {
  const trimmed = value?.trim().toUpperCase() ?? "";
  return trimmed ? trimmed : null;
}

/**
 * Validate offer compensation + date terms. Returns a neutral result so both
 * the server-action layer (string errors) and the REST layer (ApiError) can
 * map it to their own error shape.
 *
 * Rules:
 *  - `expiresAt` is the respond-by deadline. It must fall on or before the
 *    start date (compared as calendar days; the deadline is read in the
 *    workspace timezone) when both are set.
 *  - `expiresAt`, when set, must be in the future. A draft whose deadline
 *    already passed can neither be sent nor accepted.
 *  - `currency` must be an ISO 4217 code; it and `salaryPeriod` require a
 *    `salaryAmount`.
 */
export function assertOfferTerms(
  values: OfferTerms,
  options: { timeZone?: string | null; now?: Date } = {},
): TermsResult {
  const now = options.now ?? new Date();
  if (values.expiresAt && values.expiresAt.getTime() < now.getTime()) {
    return {
      ok: false,
      code: "respondByInPast",
      message: "The respond-by date cannot be in the past.",
    };
  }
  if (values.expiresAt && values.startDate) {
    const respondByDay = calendarDayInTimeZone(
      values.expiresAt,
      resolveOfferTimeZone(options.timeZone),
    );
    if (respondByDay > startDayOf(values.startDate)) {
      return {
        ok: false,
        code: "respondByAfterStart",
        message: "The respond-by date must be on or before the start date.",
      };
    }
  }
  if (values.currency !== null && !isIsoCurrencyCode(values.currency)) {
    return {
      ok: false,
      code: "currencyInvalid",
      message: "Currency must be a valid ISO 4217 code such as USD or EUR.",
    };
  }
  if (values.salaryAmount === null) {
    if (values.currency !== null || values.salaryPeriod !== null) {
      return {
        ok: false,
        code: "currencyNeedsSalary",
        message: "Currency and salary period require a salary amount.",
      };
    }
  }
  return { ok: true };
}

/** Workspace timezone (IANA) used to read and set offer deadlines. */
export async function getWorkspaceTimeZone(workspaceId: string): Promise<string> {
  const [row] = await db
    .select({ timezone: workspaceSettings.timezone })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId))
    .limit(1);
  return resolveOfferTimeZone(row?.timezone);
}

/** Stable hash of the terms a letter or approval refers to. */
export function hashOfferTerms(
  terms: Pick<
    OfferTermsSnapshot,
    | "title"
    | "salaryAmount"
    | "currency"
    | "salaryPeriod"
    | "equity"
    | "startDate"
    | "expiresAt"
    | "notes"
  > & { letterTemplateId?: string | null },
): string {
  const canonical = JSON.stringify([
    terms.title,
    terms.salaryAmount,
    terms.currency,
    terms.salaryPeriod,
    terms.equity,
    terms.startDate?.toISOString() ?? null,
    terms.expiresAt?.toISOString() ?? null,
    terms.notes,
    terms.letterTemplateId ?? null,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

/** Whether an offer's respond-by deadline has passed (at `at`, default now). */
export function offerHasExpired(
  expiresAt: Date | null,
  at: Date = new Date(),
): boolean {
  return !!expiresAt && expiresAt.getTime() < at.getTime();
}

/** Draft letters are only exposed to the authenticated field-placement flow. */
export function canDownloadOfferLetter(
  status: string,
  purpose: string | null,
): boolean {
  if (status === "withdrawn") return false;
  const isUnsent = status === "draft" || status === "pending_approval";
  return !isUnsent || purpose === "placement";
}

export type OfferRecipient = {
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  /** The candidate's preferred language for messages and documents. */
  preferredEmailLocale: string | null;
};

/** Candidate contact + company name for offer emails, workspace-scoped. Shared
 *  by both layers to avoid two copies of the same candidates ⨝ organization
 *  join drifting apart. */
export async function getOfferRecipient(
  workspaceId: string,
  candidateId: string,
): Promise<OfferRecipient | null> {
  const [row] = await db
    .select({
      email: candidates.email,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      companyName: organization.name,
      preferredEmailLocale: candidates.preferredEmailLocale,
    })
    .from(candidates)
    .innerJoin(organization, eq(organization.id, candidates.workspaceId))
    .where(
      and(
        eq(candidates.id, candidateId),
        eq(candidates.workspaceId, workspaceId),
        isNull(candidates.deletedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}
