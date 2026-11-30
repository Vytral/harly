import "server-only";

import { and, desc, eq } from "drizzle-orm";

import { db, emailTemplateVariants, emailTemplates } from "@harly/db";

import { getWorkspaceContext } from "@/features/workspaces/context";
import {
  interpolateTemplate,
  interpolateTemplateHtml,
  type TemplateValues,
} from "@/features/email-templates/interpolate";
import { sanitizeTemplateHtml } from "@/features/email-templates/template-html.server";

import type { EmailTemplateItem, TemplateType } from "./shared";
import { SYSTEM_TEMPLATE_TYPES } from "./shared";

export type { EmailTemplateItem, TemplateType } from "./shared";
export { SYSTEM_TEMPLATE_TYPES } from "./shared";

const templateColumns = {
  id: emailTemplates.id,
  name: emailTemplates.name,
  type: emailTemplates.type,
  subject: emailTemplates.subject,
  body: emailTemplates.body,
  isActive: emailTemplates.isActive,
  updatedAt: emailTemplates.updatedAt,
};

export async function listEmailTemplates(): Promise<EmailTemplateItem[]> {
  const { organization: workspace } = await getWorkspaceContext();

  const rows = await db
    .select(templateColumns)
    .from(emailTemplates)
    .where(eq(emailTemplates.workspaceId, workspace.id))
    .orderBy(desc(emailTemplates.updatedAt));

  return rows.map((row) => ({
    ...row,
    type: (row.type ?? "general") as TemplateType,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function getEmailTemplate(
  templateId: string,
): Promise<EmailTemplateItem | null> {
  const { organization: workspace } = await getWorkspaceContext();

  const [row] = await db
    .select(templateColumns)
    .from(emailTemplates)
    .where(
      and(
        eq(emailTemplates.workspaceId, workspace.id),
        eq(emailTemplates.id, templateId),
      ),
    )
    .limit(1);

  return row
    ? { ...row, type: (row.type ?? "general") as TemplateType, updatedAt: row.updatedAt.toISOString() }
    : null;
}

type TemplateContent = { subject: string; body: string };

/**
 * The content of a template for one recipient language: the variant written
 * for `locale` when it exists, else the template's own (default-language)
 * content.
 */
async function contentForLocale(
  template: { id: string } & TemplateContent,
  locale: string | null | undefined,
): Promise<TemplateContent> {
  if (!locale) return template;
  const [variant] = await db
    .select({ subject: emailTemplateVariants.subject, body: emailTemplateVariants.body })
    .from(emailTemplateVariants)
    .where(
      and(
        eq(emailTemplateVariants.templateId, template.id),
        eq(emailTemplateVariants.locale, locale),
      ),
    )
    .limit(1);
  return variant ?? template;
}

/**
 * The workspace's active custom template for a system trigger type, if any,
 * in the candidate's language when a variant exists. Used by the
 * pipeline/offers/interviews auto-email senders to override the hardcoded
 * react-email default. Returns null when the workspace hasn't designated a
 * template as active for that type.
 */
export async function getActiveEmailTemplate(
  workspaceId: string,
  type: (typeof SYSTEM_TEMPLATE_TYPES)[number],
  locale?: string | null,
): Promise<{ subject: string; body: string } | null> {
  const [row] = await db
    .select({
      id: emailTemplates.id,
      subject: emailTemplates.subject,
      body: emailTemplates.body,
    })
    .from(emailTemplates)
    .where(
      and(
        eq(emailTemplates.workspaceId, workspaceId),
        eq(emailTemplates.type, type),
        eq(emailTemplates.isActive, true),
      ),
    )
    .limit(1);

  return row ? contentForLocale(row, locale) : null;
}

/**
 * Fetch + interpolate + sanitize the workspace's active template for a
 * system trigger, ready to drop into `CustomTemplateEmail`. Returns null
 * when no template is active for that type (caller falls back to the
 * hardcoded react-email default). `locale` is the candidate's email language.
 */
export async function renderActiveEmailTemplate(
  workspaceId: string,
  type: (typeof SYSTEM_TEMPLATE_TYPES)[number],
  values: TemplateValues,
  locale?: string | null,
): Promise<{ subject: string; bodyHtml: string } | null> {
  const template = await getActiveEmailTemplate(workspaceId, type, locale);
  if (!template) return null;

  return {
    subject: interpolateTemplate(template.subject, values),
    bodyHtml: sanitizeTemplateHtml(interpolateTemplateHtml(template.body, values)),
  };
}

/**
 * Interpolate + sanitize one specific rejection template, for a rejection
 * where the recruiter picked the template. Null when it no longer exists or
 * is not a rejection template of this workspace.
 */
export async function renderRejectionTemplateById(
  workspaceId: string,
  templateId: string,
  values: TemplateValues,
  locale?: string | null,
): Promise<{ subject: string; bodyHtml: string } | null> {
  const [template] = await db
    .select({
      id: emailTemplates.id,
      subject: emailTemplates.subject,
      body: emailTemplates.body,
    })
    .from(emailTemplates)
    .where(
      and(
        eq(emailTemplates.workspaceId, workspaceId),
        eq(emailTemplates.id, templateId),
        eq(emailTemplates.type, "rejection"),
      ),
    )
    .limit(1);
  if (!template) return null;
  const content = await contentForLocale(template, locale);

  return {
    subject: interpolateTemplate(content.subject, values),
    bodyHtml: sanitizeTemplateHtml(interpolateTemplateHtml(content.body, values)),
  };
}
