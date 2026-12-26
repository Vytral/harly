"use server";

import { createElement } from "react";
import { revalidatePath } from "next/cache";
import { and, desc, eq, ne, notInArray, sql } from "drizzle-orm";
import { getTranslations } from "@/i18n/server";
import { z } from "zod";

import { CustomTemplateEmail } from "@harly/emails";
import { supportedEmailLocales } from "@harly/config/email-locale";
import {
  db,
  emailTemplateVariants,
  emailTemplateVersions,
  emailTemplates,
  user,
} from "@harly/db";

import {
  findUnavailableVariables,
  interpolateTemplate,
  interpolateTemplateHtml,
  valuesForType,
} from "@/features/email-templates/interpolate";
import { buildSampleValues } from "@/features/email-templates/sample-values";
import type { EmailTemplateVersionItem, TemplateType } from "@/features/email-templates/shared";
import { sanitizeTemplateHtml } from "@/features/email-templates/template-html.server";
import { getWorkspaceContext } from "@/features/workspaces/context";
import { requirePermission } from "@/features/workspaces/permissions-server";
import { logAuditEvent } from "@/lib/audit-log";
import { sendWorkspaceEmail } from "@/lib/email";
import { getWorkspaceEmailBranding } from "@/lib/email/branding";
import { createLogger } from "@/lib/logger";
import { enforceRateLimit } from "@/server/api/ratelimit";

const log = createLogger("email-templates");

const TEMPLATE_TYPES = [
  "general",
  "interview_invite",
  "rejection",
  "offer",
  "screening",
  "stage_change",
] as const;

type EmailTemplatesTranslator = (key: string, values?: Record<string, string | number | Date>) => string;

function templateFieldsSchema(t: EmailTemplatesTranslator) {
  return z.object({
    name: z.string().trim().min(1, t("actions.nameRequired")).max(120),
    type: z.enum(TEMPLATE_TYPES).default("general"),
    subject: z.string().trim().min(1, t("actions.subjectRequired")).max(300),
    body: z.string().trim().min(1, t("actions.bodyRequired")).max(10_000),
  });
}

type ActionResult = { success: boolean; error?: string };

/** Earlier states kept per template (and per language variant) for restore. */
const MAX_VERSIONS_PER_TEMPLATE = 30;

/**
 * A message when the text uses a variable its type never fills. It would reach
 * the candidate as a blank, so the template is refused until it is fixed.
 */
async function unavailableVariablesMessage(
  t: EmailTemplatesTranslator,
  type: TemplateType,
  subject: string,
  body: string,
): Promise<string | null> {
  const unavailable = findUnavailableVariables(`${subject}\n${body}`, type);
  if (unavailable.length === 0) return null;
  return t("actions.variablesUnavailable", {
    variables: unavailable.map((name) => `{{${name}}}`).join(", "),
    type: t(`actions.typeNames.${type}`),
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Keep the content a template (or one of its language variants) is about to
 * lose, so a bad edit can be undone. Only the newest versions are kept.
 */
async function snapshotTemplateVersion(
  tx: Tx,
  input: {
    workspaceId: string;
    templateId: string;
    locale: string | null;
    name: string;
    subject: string;
    body: string;
    savedById: string;
  },
) {
  await tx.insert(emailTemplateVersions).values(input);
  const sameStream = and(
    eq(emailTemplateVersions.templateId, input.templateId),
    input.locale === null
      ? sql`${emailTemplateVersions.locale} is null`
      : eq(emailTemplateVersions.locale, input.locale),
  );
  const keep = await tx
    .select({ id: emailTemplateVersions.id })
    .from(emailTemplateVersions)
    .where(sameStream)
    .orderBy(desc(emailTemplateVersions.createdAt))
    .limit(MAX_VERSIONS_PER_TEMPLATE);
  await tx.delete(emailTemplateVersions).where(
    and(sameStream, notInArray(emailTemplateVersions.id, keep.map((row) => row.id))),
  );
}

function isUniqueViolation(error: unknown) {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as { code: string }).code === "23505"
  );
}

function isTransactionConflict(error: unknown) {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as { code: string }).code === "40001"
  );
}

/** On success, `templateId` is the new template, so its other languages can be saved next. */
export async function createEmailTemplate(input: {
  name: string;
  type?: string;
  subject: string;
  body: string;
}): Promise<ActionResult & { templateId?: string }> {
  const t = await getTranslations("server.emailTemplates");
  const parsed = templateFieldsSchema(t).safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("actions.invalidTemplate"),
    };
  }

  let context;
  try {
    context = await requirePermission("templates:manage");
  } catch (error) {
    log.error(error, "template permission check failed");
    return {
      success: false,
      error: t("actions.noPermission"),
    };
  }

  const variableProblem = await unavailableVariablesMessage(
    t,
    parsed.data.type,
    parsed.data.subject,
    parsed.data.body,
  );
  if (variableProblem) return { success: false, error: variableProblem };

  let templateId: string;
  try {
    const [template] = await db
      .insert(emailTemplates)
      .values({
        workspaceId: context.organization.id,
        name: parsed.data.name,
        type: parsed.data.type,
        subject: parsed.data.subject,
        body: parsed.data.body,
        createdById: context.user.id,
      })
      .returning({ id: emailTemplates.id });
    templateId = template.id;
    await logAuditEvent({
      workspaceId: context.organization.id,
      actorId: context.user.id,
      actorEmail: context.user.email,
      action: "email_template.created",
      resourceType: "email_template",
      resourceId: template.id,
      severity: "info",
      metadata: { name: parsed.data.name, type: parsed.data.type },
    });
  } catch (error) {
    log.error(error, "template write failed");
    return {
      success: false,
      error: isUniqueViolation(error)
        ? t("actions.nameTaken")
        : t("actions.saveFailed"),
    };
  }

  revalidatePath("/dashboard/templates");
  return { success: true, templateId };
}

export async function updateEmailTemplate(input: {
  templateId: string;
  name: string;
  type?: string;
  subject: string;
  body: string;
}): Promise<ActionResult> {
  const t = await getTranslations("server.emailTemplates");
  const parsed = templateFieldsSchema(t)
    .extend({ templateId: z.uuid() })
    .safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("actions.invalidTemplate"),
    };
  }

  let context;
  try {
    context = await requirePermission("templates:manage");
  } catch (error) {
    log.error(error, "template permission check failed");
    return {
      success: false,
      error: t("actions.noPermission"),
    };
  }

  const variableProblem = await unavailableVariablesMessage(
    t,
    parsed.data.type,
    parsed.data.subject,
    parsed.data.body,
  );
  if (variableProblem) return { success: false, error: variableProblem };

  try {
    const updated = await db.transaction(
      async (tx) => {
        const [template] = await tx
          .select({
            id: emailTemplates.id,
            type: emailTemplates.type,
            isActive: emailTemplates.isActive,
            name: emailTemplates.name,
            subject: emailTemplates.subject,
            body: emailTemplates.body,
          })
          .from(emailTemplates)
          .where(
            and(
              eq(emailTemplates.workspaceId, context.organization.id),
              eq(emailTemplates.id, parsed.data.templateId),
            ),
          )
          .limit(1);

        if (!template) return false;

        // Changing the type of an active template would otherwise collide with
        // the active template in its new type. Clear that sibling first.
        if (template.isActive && template.type !== parsed.data.type) {
          await tx
            .update(emailTemplates)
            .set({ isActive: false })
            .where(
              and(
                eq(emailTemplates.workspaceId, context.organization.id),
                eq(emailTemplates.type, parsed.data.type),
                eq(emailTemplates.isActive, true),
              ),
            );
        }

        // A template goes live the moment it is saved, so keep what it said before.
        if (
          template.name !== parsed.data.name ||
          template.subject !== parsed.data.subject ||
          template.body !== parsed.data.body
        ) {
          await snapshotTemplateVersion(tx, {
            workspaceId: context.organization.id,
            templateId: template.id,
            locale: null,
            name: template.name,
            subject: template.subject,
            body: template.body,
            savedById: context.user.id,
          });
        }

        await tx
          .update(emailTemplates)
          .set({
            name: parsed.data.name,
            type: parsed.data.type,
            subject: parsed.data.subject,
            body: parsed.data.body,
          })
          .where(
            and(
              eq(emailTemplates.workspaceId, context.organization.id),
              eq(emailTemplates.id, parsed.data.templateId),
            ),
          );
        return true;
      },
      { isolationLevel: "serializable" },
    );

    if (!updated) return { success: false, error: t("actions.notFound") };
    await logAuditEvent({
      workspaceId: context.organization.id,
      actorId: context.user.id,
      actorEmail: context.user.email,
      action: "email_template.updated",
      resourceType: "email_template",
      resourceId: parsed.data.templateId,
      severity: "info",
      metadata: { name: parsed.data.name, type: parsed.data.type },
    });
  } catch (error) {
    log.error(error, "template write failed");
    return {
      success: false,
      error: isUniqueViolation(error)
        ? t("actions.updateNameConflict")
        : isTransactionConflict(error)
          ? t("actions.updateConflict")
          : t("actions.updateFailed"),
    };
  }

  revalidatePath("/dashboard/templates");
  return { success: true };
}

/**
 * Mark a template as the one used automatically for its `type`'s system
 * auto-email (reject / stage-change / offer / interview-scheduled), or unset
 * it back to the hardcoded default. Only one template per (workspace, type)
 * can be active — activating one deactivates any sibling of the same type.
 */
export async function setActiveEmailTemplate(input: {
  templateId: string;
  active: boolean;
}): Promise<ActionResult> {
  const t = await getTranslations("server.emailTemplates");
  const parsed = z
    .object({ templateId: z.uuid(), active: z.boolean() })
    .safeParse(input);
  if (!parsed.success) return { success: false, error: t("actions.invalidTemplate") };

  let context;
  try {
    context = await requirePermission("templates:manage");
  } catch (error) {
    log.error(error, "template permission check failed");
    return {
      success: false,
      error: t("actions.noPermission"),
    };
  }

  const workspaceId = context.organization.id;

  let template: { id: string; type: (typeof TEMPLATE_TYPES)[number] } | null;
  try {
    template = await db.transaction(
      async (tx) => {
        const [current] = await tx
          .select({ id: emailTemplates.id, type: emailTemplates.type })
          .from(emailTemplates)
          .where(
            and(
              eq(emailTemplates.workspaceId, workspaceId),
              eq(emailTemplates.id, parsed.data.templateId),
            ),
          )
          .limit(1);

        if (!current) return null;

        if (parsed.data.active) {
          // Clear the previous active template before activating this one. The
          // partial unique index is the final guard against concurrent writes.
          await tx
            .update(emailTemplates)
            .set({ isActive: false })
            .where(
              and(
                eq(emailTemplates.workspaceId, workspaceId),
                eq(emailTemplates.type, current.type),
                eq(emailTemplates.isActive, true),
                ne(emailTemplates.id, current.id),
              ),
            );
        }

        await tx
          .update(emailTemplates)
          .set({ isActive: parsed.data.active })
          .where(
            and(
              eq(emailTemplates.workspaceId, workspaceId),
              eq(emailTemplates.id, current.id),
            ),
          );
        return current;
      },
      { isolationLevel: "serializable" },
    );
  } catch (error) {
    log.error(error, "template activation failed");
    return {
      success: false,
      error:
        isUniqueViolation(error) || isTransactionConflict(error)
          ? t("actions.activateConflict")
          : t("actions.updateFailed"),
    };
  }

  if (!template) return { success: false, error: t("actions.notFound") };

  await logAuditEvent({
    workspaceId,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: parsed.data.active
      ? "email_template.activated"
      : "email_template.deactivated",
    resourceType: "email_template",
    resourceId: template.id,
    severity: "info",
    metadata: { type: template.type },
  });

  revalidatePath("/dashboard/templates");
  return { success: true };
}

export async function deleteEmailTemplate(input: {
  templateId: string;
}): Promise<ActionResult> {
  const t = await getTranslations("server.emailTemplates");
  const parsed = z.object({ templateId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { success: false, error: t("actions.invalidTemplate") };

  let context;
  try {
    context = await requirePermission("templates:manage");
  } catch (error) {
    log.error(error, "template permission check failed");
    return {
      success: false,
      error: t("actions.noPermission"),
    };
  }

  await db
    .delete(emailTemplates)
    .where(
      and(
        eq(emailTemplates.workspaceId, context.organization.id),
        eq(emailTemplates.id, parsed.data.templateId),
      ),
    );
  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "email_template.deleted",
    resourceType: "email_template",
    resourceId: parsed.data.templateId,
    severity: "warning",
  });

  revalidatePath("/dashboard/templates");
  return { success: true };
}

const variantSchema = (t: EmailTemplatesTranslator) =>
  z.object({
    templateId: z.uuid(),
    locale: z.enum(supportedEmailLocales, { error: t("actions.invalidLocale") }),
    subject: z.string().trim().min(1, t("actions.subjectRequired")).max(300),
    body: z.string().trim().min(1, t("actions.bodyRequired")).max(10_000),
  });

/**
 * Write a template for one recipient language. A candidate whose email
 * language has a variant receives it; everyone else receives the template
 * itself.
 */
export async function saveEmailTemplateVariant(input: {
  templateId: string;
  locale: string;
  subject: string;
  body: string;
}): Promise<ActionResult> {
  const t = await getTranslations("server.emailTemplates");
  const parsed = variantSchema(t).safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? t("actions.invalidTemplate") };
  }
  let context;
  try {
    context = await requirePermission("templates:manage");
  } catch (error) {
    log.error(error, "template permission check failed");
    return { success: false, error: t("actions.noPermission") };
  }
  const workspaceId = context.organization.id;

  const [template] = await db
    .select({ id: emailTemplates.id, type: emailTemplates.type, name: emailTemplates.name })
    .from(emailTemplates)
    .where(and(eq(emailTemplates.workspaceId, workspaceId), eq(emailTemplates.id, parsed.data.templateId)))
    .limit(1);
  if (!template) return { success: false, error: t("actions.notFound") };
  const variableProblem = await unavailableVariablesMessage(
    t,
    template.type,
    parsed.data.subject,
    parsed.data.body,
  );
  if (variableProblem) return { success: false, error: variableProblem };

  try {
    await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ subject: emailTemplateVariants.subject, body: emailTemplateVariants.body })
        .from(emailTemplateVariants)
        .where(
          and(
            eq(emailTemplateVariants.templateId, template.id),
            eq(emailTemplateVariants.locale, parsed.data.locale),
          ),
        )
        .limit(1);
      if (existing && (existing.subject !== parsed.data.subject || existing.body !== parsed.data.body)) {
        await snapshotTemplateVersion(tx, {
          workspaceId,
          templateId: template.id,
          locale: parsed.data.locale,
          name: template.name,
          subject: existing.subject,
          body: existing.body,
          savedById: context.user.id,
        });
      }
      await tx
        .insert(emailTemplateVariants)
        .values({
          workspaceId,
          templateId: template.id,
          locale: parsed.data.locale,
          subject: parsed.data.subject,
          body: parsed.data.body,
        })
        .onConflictDoUpdate({
          target: [emailTemplateVariants.templateId, emailTemplateVariants.locale],
          set: { subject: parsed.data.subject, body: parsed.data.body, updatedAt: new Date() },
        });
    });
    await logAuditEvent({
      workspaceId,
      actorId: context.user.id,
      actorEmail: context.user.email,
      action: "email_template.variant_saved",
      resourceType: "email_template",
      resourceId: template.id,
      severity: "info",
      metadata: { locale: parsed.data.locale },
    });
  } catch (error) {
    log.error(error, "template variant write failed");
    return { success: false, error: t("actions.saveFailed") };
  }
  revalidatePath("/dashboard/templates");
  return { success: true };
}

export async function deleteEmailTemplateVariant(input: {
  templateId: string;
  locale: string;
}): Promise<ActionResult> {
  const t = await getTranslations("server.emailTemplates");
  const parsed = z
    .object({ templateId: z.uuid(), locale: z.enum(supportedEmailLocales) })
    .safeParse(input);
  if (!parsed.success) return { success: false, error: t("actions.invalidTemplate") };
  let context;
  try {
    context = await requirePermission("templates:manage");
  } catch (error) {
    log.error(error, "template permission check failed");
    return { success: false, error: t("actions.noPermission") };
  }
  const removed = await db
    .delete(emailTemplateVariants)
    .where(
      and(
        eq(emailTemplateVariants.workspaceId, context.organization.id),
        eq(emailTemplateVariants.templateId, parsed.data.templateId),
        eq(emailTemplateVariants.locale, parsed.data.locale),
      ),
    )
    .returning({ id: emailTemplateVariants.id });
  if (removed.length === 0) return { success: false, error: t("actions.notFound") };
  await logAuditEvent({
    workspaceId: context.organization.id,
    actorId: context.user.id,
    actorEmail: context.user.email,
    action: "email_template.variant_deleted",
    resourceType: "email_template",
    resourceId: parsed.data.templateId,
    severity: "warning",
    metadata: { locale: parsed.data.locale },
  });
  revalidatePath("/dashboard/templates");
  return { success: true };
}

/** Earlier states of a template and its variants, newest first. */
export async function listEmailTemplateVersions(input: {
  templateId: string;
}): Promise<{ success: true; versions: EmailTemplateVersionItem[] } | { success: false; error: string }> {
  const t = await getTranslations("server.emailTemplates");
  const parsed = z.object({ templateId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { success: false, error: t("actions.invalidTemplate") };
  try {
    await requirePermission("templates:manage");
  } catch {
    return { success: false, error: t("actions.noPermission") };
  }
  const { organization } = await getWorkspaceContext();
  const rows = await db
    .select({
      id: emailTemplateVersions.id,
      locale: emailTemplateVersions.locale,
      name: emailTemplateVersions.name,
      subject: emailTemplateVersions.subject,
      body: emailTemplateVersions.body,
      createdAt: emailTemplateVersions.createdAt,
      savedByName: user.name,
    })
    .from(emailTemplateVersions)
    .leftJoin(user, eq(user.id, emailTemplateVersions.savedById))
    .where(
      and(
        eq(emailTemplateVersions.workspaceId, organization.id),
        eq(emailTemplateVersions.templateId, parsed.data.templateId),
      ),
    )
    .orderBy(desc(emailTemplateVersions.createdAt))
    .limit(MAX_VERSIONS_PER_TEMPLATE * 2);
  return {
    success: true,
    versions: rows.map(({ createdAt, ...row }) => ({ ...row, savedAt: createdAt.toISOString() })),
  };
}

/**
 * Put an earlier version back. What the template says now is kept as a version
 * itself, so a restore can be undone too. The template's name is not restored.
 */
export async function restoreEmailTemplateVersion(input: {
  templateId: string;
  versionId: string;
}): Promise<ActionResult> {
  const t = await getTranslations("server.emailTemplates");
  const parsed = z.object({ templateId: z.uuid(), versionId: z.uuid() }).safeParse(input);
  if (!parsed.success) return { success: false, error: t("actions.invalidTemplate") };
  let context;
  try {
    context = await requirePermission("templates:manage");
  } catch (error) {
    log.error(error, "template permission check failed");
    return { success: false, error: t("actions.noPermission") };
  }
  const workspaceId = context.organization.id;

  try {
    const outcome = await db.transaction(async (tx) => {
      const [version] = await tx
        .select()
        .from(emailTemplateVersions)
        .where(
          and(
            eq(emailTemplateVersions.workspaceId, workspaceId),
            eq(emailTemplateVersions.templateId, parsed.data.templateId),
            eq(emailTemplateVersions.id, parsed.data.versionId),
          ),
        )
        .limit(1);
      const [template] = await tx
        .select()
        .from(emailTemplates)
        .where(and(eq(emailTemplates.workspaceId, workspaceId), eq(emailTemplates.id, parsed.data.templateId)))
        .limit(1);
      if (!version || !template) return { ok: false as const, error: t("actions.notFound") };
      const problem = await unavailableVariablesMessage(t, template.type, version.subject, version.body);
      if (problem) return { ok: false as const, error: problem };

      if (version.locale === null) {
        await snapshotTemplateVersion(tx, {
          workspaceId,
          templateId: template.id,
          locale: null,
          name: template.name,
          subject: template.subject,
          body: template.body,
          savedById: context.user.id,
        });
        await tx
          .update(emailTemplates)
          .set({ subject: version.subject, body: version.body })
          .where(eq(emailTemplates.id, template.id));
      } else {
        const [current] = await tx
          .select({ subject: emailTemplateVariants.subject, body: emailTemplateVariants.body })
          .from(emailTemplateVariants)
          .where(
            and(
              eq(emailTemplateVariants.templateId, template.id),
              eq(emailTemplateVariants.locale, version.locale),
            ),
          )
          .limit(1);
        if (current) {
          await snapshotTemplateVersion(tx, {
            workspaceId,
            templateId: template.id,
            locale: version.locale,
            name: template.name,
            subject: current.subject,
            body: current.body,
            savedById: context.user.id,
          });
        }
        await tx
          .insert(emailTemplateVariants)
          .values({
            workspaceId,
            templateId: template.id,
            locale: version.locale,
            subject: version.subject,
            body: version.body,
          })
          .onConflictDoUpdate({
            target: [emailTemplateVariants.templateId, emailTemplateVariants.locale],
            set: { subject: version.subject, body: version.body, updatedAt: new Date() },
          });
      }
      return { ok: true as const, locale: version.locale };
    });
    if (!outcome.ok) return { success: false, error: outcome.error };
    await logAuditEvent({
      workspaceId,
      actorId: context.user.id,
      actorEmail: context.user.email,
      action: "email_template.version_restored",
      resourceType: "email_template",
      resourceId: parsed.data.templateId,
      severity: "info",
      metadata: { versionId: parsed.data.versionId, locale: outcome.locale },
    });
  } catch (error) {
    log.error(error, "template restore failed");
    return { success: false, error: t("actions.updateFailed") };
  }
  revalidatePath("/dashboard/templates");
  return { success: true };
}

/**
 * Send the template as it is in the editor, with example values, to the person
 * editing it. A template goes live when it is saved, so this is the way to see
 * it in a real inbox first. It tests the unsaved draft, so nothing is changed.
 */
export async function sendTestEmailTemplate(input: {
  type: string;
  subject: string;
  body: string;
  locale?: string | null;
}): Promise<ActionResult> {
  const t = await getTranslations("server.emailTemplates");
  const parsed = z
    .object({
      type: z.enum(TEMPLATE_TYPES),
      subject: z.string().trim().min(1, t("actions.subjectRequired")).max(300),
      body: z.string().trim().min(1, t("actions.bodyRequired")).max(10_000),
      locale: z.enum(supportedEmailLocales).nullish(),
    })
    .safeParse(input);
  if (!parsed.success) {
    return { success: false, error: parsed.error.issues[0]?.message ?? t("actions.invalidTemplate") };
  }
  let context;
  try {
    context = await requirePermission("templates:manage");
  } catch (error) {
    log.error(error, "template permission check failed");
    return { success: false, error: t("actions.noPermission") };
  }
  try {
    await enforceRateLimit(`template-test:${context.organization.id}:${context.user.id}`, {
      limit: 20,
      windowMs: 60 * 60_000,
    });
  } catch {
    return { success: false, error: t("actions.testRateLimited") };
  }

  const samples = await getTranslations("labels.emailTemplates.samples");
  const branding = await getWorkspaceEmailBranding(context.organization.id);
  const values = valuesForType(
    parsed.data.type,
    buildSampleValues((key) => samples(key), branding.name),
  );
  let failure: string | null = null;
  const delivered = await sendWorkspaceEmail(
    context.organization.id,
    {
      to: context.user.email,
      subject: `${t("actions.testSubjectPrefix")} ${interpolateTemplate(parsed.data.subject, values)}`,
      react: createElement(CustomTemplateEmail, {
        bodyHtml: sanitizeTemplateHtml(interpolateTemplateHtml(parsed.data.body, values)),
        locale: parsed.data.locale,
        // Real invitations carry this block under the template, so the test does too.
        interview:
          parsed.data.type === "interview_invite"
            ? {
                when: `${values.interview_date}, ${values.interview_time}`,
                location: values.interview_location,
              }
            : undefined,
        companyName: branding.name,
        companyLogoUrl: branding.logoUrl ?? undefined,
        hideBranding: branding.hideBranding,
        accentColor: branding.primaryColor ?? undefined,
        socialLinks: branding.socialLinks,
      }),
    },
    context.user.id,
    {
      onFailure: (reason) => {
        failure = reason.reason;
      },
    },
  );
  if (!delivered) {
    return {
      success: false,
      error: failure === "no_sender" ? t("actions.testNoSender") : t("actions.testFailed"),
    };
  }
  return { success: true };
}
