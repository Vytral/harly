import "server-only";

import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { getLocale, getTranslations } from "@/i18n/server";

import {
  applications,
  candidates,
  db,
  jobStages,
  jobs,
  offers,
  organization,
  user as authUsers,
  workflowDocumentTemplates,
} from "@harly/db";

import {
  TEMPLATE_VARIABLES,
  findUnknownVariables,
  interpolateTemplate,
  type TemplateValues,
} from "@/features/email-templates/interpolate";
import { sanitizeTemplateHtml } from "@/features/email-templates/template-html.server";
import { getHarlyPublicOrigin } from "@/lib/public-origin";
import { getWorkspaceTimeZone } from "@/features/offers/core";
import { actorHoldsPermission, resolveActorAccess } from "@/features/workspaces/actor-access";
import { formatOfferComp } from "@/features/offers/shared";

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Variable values for one application, the manual twin of the workflow
 * runtime's loader. Interview-only values stay blank: a hand-generated
 * document has no interview in context.
 */
async function loadApplicationValues(input: {
  workspaceId: string;
  actorId: string;
  applicationId: string;
  /** The offer the offer variables describe. Defaults to the application's current offer. */
  offerId?: string;
  locale: string;
}): Promise<{ values: TemplateValues; candidateId: string } | null> {
  const [row] = await db
    .select({
      candidateId: candidates.id,
      firstName: candidates.firstName,
      lastName: candidates.lastName,
      jobTitle: jobs.title,
      stageName: jobStages.name,
    })
    .from(applications)
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .innerJoin(jobs, eq(jobs.id, applications.jobId))
    .leftJoin(jobStages, eq(jobStages.id, applications.currentStageId))
    .where(
      and(
        eq(applications.workspaceId, input.workspaceId),
        eq(applications.id, input.applicationId),
        isNull(candidates.deletedAt),
        isNull(jobs.deletedAt),
      ),
    )
    .limit(1);
  if (!row) return null;
  const [[workspace], [actor], offer] = await Promise.all([
    db.select({ name: organization.name }).from(organization).where(eq(organization.id, input.workspaceId)).limit(1),
    db.select({ name: authUsers.name }).from(authUsers).where(eq(authUsers.id, input.actorId)).limit(1),
    // Offer terms (salary, equity, notes) are only for members who may manage offers.
    resolveActorAccess(input.workspaceId, input.actorId).then((access) =>
      access && actorHoldsPermission(access, "offers:manage") ? loadOfferForTemplate(input) : null,
    ),
  ]);
  const timeZone = await getWorkspaceTimeZone(input.workspaceId);
  const origin = getHarlyPublicOrigin();
  return {
    candidateId: row.candidateId,
    values: {
      candidate_first_name: row.firstName,
      candidate_last_name: row.lastName,
      candidate_full_name: `${row.firstName} ${row.lastName}`.trim(),
      job_title: row.jobTitle,
      stage_name: row.stageName ?? "",
      company_name: workspace?.name ?? "Harly",
      sender_name: actor?.name ?? "",
      portal_link: `${origin}/portal/applications/${input.applicationId}`,
      ...(offer ? offerTemplateValues(offer, { locale: input.locale, timeZone }) : {
        offer_title: "",
        offer_salary: "",
        offer_equity: "",
        offer_notes: "",
        offer_expiry: "",
        offer_start_date: "",
      }),
    },
  };
}

/**
 * The offer the template variables describe: the explicit one, else the
 * application's most recent offer that is still alive or was accepted. A
 * withdrawn, declined or expired offer never fills in a new document.
 */
async function loadOfferForTemplate(input: {
  workspaceId: string;
  applicationId: string;
  offerId?: string;
}) {
  const [row] = await db
    .select({
      title: offers.title,
      salaryAmount: offers.salaryAmount,
      currency: offers.currency,
      salaryPeriod: offers.salaryPeriod,
      equity: offers.equity,
      notes: offers.notes,
      expiresAt: offers.expiresAt,
      startDate: offers.startDate,
    })
    .from(offers)
    .where(
      and(
        eq(offers.workspaceId, input.workspaceId),
        eq(offers.applicationId, input.applicationId),
        input.offerId
          ? eq(offers.id, input.offerId)
          : inArray(offers.status, ["draft", "sent", "accepted"]),
      ),
    )
    .orderBy(desc(offers.createdAt))
    .limit(1);
  return row ?? null;
}

/** Offer variables for a template, formatted for the reader's locale. */
export function offerTemplateValues(
  offer: {
    title: string;
    salaryAmount: number | null;
    currency: string | null;
    salaryPeriod: "annual" | "monthly" | null;
    equity: string | null;
    notes: string | null;
    expiresAt: Date | null;
    startDate: Date | null;
  },
  options: { locale: string; timeZone: string },
): TemplateValues {
  const day = (date: Date | null, timeZone: string) =>
    date
      ? new Intl.DateTimeFormat(options.locale, { dateStyle: "long", timeZone }).format(date)
      : "";
  return {
    offer_title: offer.title,
    offer_salary: formatOfferComp(offer, options.locale) ?? "",
    offer_equity: offer.equity ?? "",
    offer_notes: offer.notes ?? "",
    // The respond-by deadline is an instant read in the workspace timezone; the
    // start date is a calendar day stored at noon UTC.
    offer_expiry: day(offer.expiresAt, options.timeZone),
    offer_start_date: day(offer.startDate, "UTC"),
  };
}

export type RenderedTemplate =
  | {
      ok: true;
      title: string;
      /** Interpolated, sanitized body HTML (what the PDF is rendered from). */
      body: string;
      candidateId: string;
      templateName: string;
      /** Variables the template uses that have no value for this candidate. */
      blank: string[];
    }
  | { ok: false; error: string };

/** Fill one workspace template with one application's data. */
export async function renderTemplateForApplication(input: {
  workspaceId: string;
  actorId: string;
  templateId: string;
  applicationId: string;
  /** Fill the offer variables from this offer instead of the current one. */
  offerId?: string;
  /** Language for dates and money; defaults to the signed-in user's. */
  locale?: string;
}): Promise<RenderedTemplate> {
  const t = await getTranslations("server.documents.generateFromTemplate");
  const locale = input.locale ?? (await getLocale());
  const [template] = await db
    .select({
      name: workflowDocumentTemplates.name,
      title: workflowDocumentTemplates.title,
      body: workflowDocumentTemplates.body,
    })
    .from(workflowDocumentTemplates)
    .where(
      and(
        eq(workflowDocumentTemplates.workspaceId, input.workspaceId),
        eq(workflowDocumentTemplates.id, input.templateId),
        isNull(workflowDocumentTemplates.archivedAt),
      ),
    )
    .limit(1);
  if (!template) return { ok: false, error: t("templateNotFound") };
  const unknown = findUnknownVariables(`${template.title}\n${template.body}`);
  if (unknown.length > 0) {
    return { ok: false, error: t("unknownVariables", { names: unknown.join(", ") }) };
  }
  const loaded = await loadApplicationValues({ ...input, locale });
  if (!loaded) return { ok: false, error: t("applicationNotFound") };

  const { values } = loaded;
  const escaped = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, escapeHtml(value ?? "")]),
  ) as TemplateValues;
  const used = `${template.title}\n${template.body}`;
  const blank = TEMPLATE_VARIABLES.filter(
    (variable) =>
      !values[variable.key] && new RegExp(`\\{\\{\\s*${variable.key}\\s*\\}\\}`, "i").test(used),
  ).map((variable) => variable.key);
  return {
    ok: true,
    title: interpolateTemplate(template.title, values).replace(/[\r\n]/g, " ").trim(),
    body: sanitizeTemplateHtml(interpolateTemplate(template.body, escaped)).trim(),
    candidateId: loaded.candidateId,
    templateName: template.name,
    blank,
  };
}
