"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";
import Link from "next/link";

import { sendCandidateMessage, generateEmailDraftAction } from "@/features/candidates/actions";
import { DrawerLayout } from "@/features/candidates/DrawerLayout";
import { SubjectRow } from "@/components/ui/subject-row";
import { EMAIL_DRAFT_TYPES, type EmailDraftType } from "@/features/candidates/email-draft-types";
import {
  interpolateTemplate,
  type TemplateValues,
} from "@/features/email-templates/interpolate";
import { MailComposer, type ComposerTemplate } from "@/features/mailbox/MailComposer";
import { Sheet, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

export type EmailTemplateOption = {
  id: string;
  name: string;
  /** The template type; templates passed without one are treated as free-form. */
  type?: string;
  subject: string;
  body: string;
};

/** The workspace's email templates filled in with this candidate's details, for the composer. */
export function toComposerTemplates(
  templates: EmailTemplateOption[],
  values: TemplateValues,
): ComposerTemplate[] {
  return templates.map((template) => ({
    id: template.id,
    name: template.name,
    subject: interpolateTemplate(template.subject, values),
    body: interpolateTemplate(template.body, values),
  }));
}

export function EmailDrawer({
  candidateId,
  workspaceId,
  email,
  name,
  avatarUrl,
  trigger,
  templates = [],
  templateValues = {},
  aiConfigured = false,
}: {
  candidateId: string;
  workspaceId: string;
  email: string;
  name: string;
  /** The candidate's photo for the subject row. */
  avatarUrl?: string | null;
  trigger: ReactNode;
  templates?: EmailTemplateOption[];
  templateValues?: TemplateValues;
  aiConfigured?: boolean;
}) {
  const t = useTranslations("features.candidates.EmailDrawer");
  const router = useRouter();
  const firstName = name.trim().split(/\s+/)[0] || t("fallbackName");
  const [open, setOpen] = useState(false);
  const [selectedDraftType, setSelectedDraftType] = useState<EmailDraftType>("screening");

  const composerTemplates = toComposerTemplates(templates, templateValues);

  return (
    <Sheet open={open} onOpenChange={setOpen} mobilePresentation="bottom-on-mobile">
      <SheetTrigger asChild>{trigger}</SheetTrigger>
      <DrawerLayout
        title={t("title", { name })}
        description={t("description")}
      >
        <div className="space-y-4">
          <SubjectRow name={name} avatarUrl={avatarUrl} />
          {aiConfigured ? (
            <div className="space-y-2 rounded-xl border bg-muted/30 p-3.5">
              <p className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">{t("draftWithAi")}</p>
              <p className="text-xs text-muted-foreground">{t("draftHint")}</p>
              <div className="flex flex-wrap gap-1.5">
                {EMAIL_DRAFT_TYPES.map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setSelectedDraftType(id)}
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 text-xs font-medium transition-all duration-150 active:scale-[0.96]",
                      selectedDraftType === id
                        ? "border-primary/40 bg-primary text-primary-foreground shadow-sm"
                        : "bg-background text-muted-foreground hover:border-foreground/20 hover:text-foreground",
                    )}
                  >
                    {t(`draftTypes.${id}`)}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-xl border border-dashed px-3.5 py-2.5">
              <p className="text-[13px] text-muted-foreground">{t("aiUnavailable")}</p>
              <Link href="/settings/ai" className="text-[13px] font-medium text-primary underline-offset-2 hover:underline">{t("setUp")}</Link>
            </div>
          )}

          <MailComposer
            to={email}
            defaultBody={`<p>${t("greeting", { name: firstName })}</p><p></p>`}
            placeholder={t("writeMessage")}
            templates={composerTemplates}
            aiConfigured={aiConfigured}
            sendLabel={t("sendEmail")}
            onCancel={() => setOpen(false)}
            onDraftAI={async () => {
              const result = await generateEmailDraftAction({ candidateId, type: selectedDraftType });
              if (!result.ok) {
                if (result.reason === "not_configured") {
                  toast.error(result.error, { action: { label: t("setUpAi"), onClick: () => router.push("/settings/ai") } });
                } else {
                  toast.error(result.error);
                }
                return null;
              }
              return { subject: result.subject, body: result.body };
            }}
            onSend={async ({ subject, html, text, attachments, idempotencyKey }) => {
              const result = await sendCandidateMessage({
                candidateId,
                workspaceId,
                idempotencyKey,
                toEmail: email,
                subject,
                body: text,
                html,
                attachments: attachments.map((file) => ({ filename: file.filename, contentType: file.contentType, base64: file.base64 })),
              });
              if (!result.success) return { ok: false, error: result.error ?? t("sendError") };
              toast.success(result.delivered ? t("emailSent") : t("savedToThread"));
              setOpen(false);
              router.refresh();
              return { ok: true };
            }}
          />
        </div>
      </DrawerLayout>
    </Sheet>
  );
}
