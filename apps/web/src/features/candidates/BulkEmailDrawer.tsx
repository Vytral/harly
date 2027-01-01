"use client";

import { useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/notification-island/toast";

import {
  previewBulkCandidateEmail,
  sendBulkCandidateEmail,
  type BulkEmailPreview,
  type BulkEmailSkipped,
} from "@/features/candidates/actions";
import type { EmailTemplateOption } from "@/features/candidates/EmailDrawer";
import { variablesForType } from "@/features/email-templates/interpolate";
import { usableInBulkEmail } from "@/features/mailbox/inbox-templates";
import { templateHtmlToPlainText } from "@/features/email-templates/plain-text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SidePanel, SidePanelClose } from "@/components/ui/side-panel";
import { Textarea } from "@/components/ui/textarea";

const BULK_VARIABLES = variablesForType("general");

function skippedSummary(skipped: BulkEmailSkipped, t: (key: string, values?: Record<string, number>) => string) {
  return [
    skipped.sample > 0 ? t("skippedSample", { count: skipped.sample }) : null,
    skipped.suppressed > 0 ? t("skippedSuppressed", { count: skipped.suppressed }) : null,
    skipped.consentEnded > 0 ? t("skippedConsentEnded", { count: skipped.consentEnded }) : null,
    skipped.missingValue > 0 ? t("skippedMissingValue", { count: skipped.missingValue }) : null,
  ].filter((part): part is string => part !== null);
}

/**
 * Bulk email to the selected candidates. Variables stay literal while writing;
 * the server fills them per candidate. The recruiter previews the email for a
 * real recipient before sending, and the send is queued through the outbox.
 */
export function BulkEmailDrawer({
  open,
  onOpenChange,
  candidateIds,
  templates,
  onSent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  candidateIds: string[];
  templates: EmailTemplateOption[];
  onSent: () => void;
}) {
  const t = useTranslations("features.candidates.BulkEmailDrawer");
  const tVariables = useTranslations("labels.emailTemplates.variables");
  const router = useRouter();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [preview, setPreview] = useState<Extract<BulkEmailPreview, { ok: true }> | null>(null);
  const [previewedText, setPreviewedText] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  // One per open composer, so a double click queues the batch once.
  const batchId = useRef<string>(crypto.randomUUID());
  const usableTemplates = templates.filter((template) => usableInBulkEmail({ ...template, type: template.type ?? "general" }));
  const textKey = `${subject}\u0000${body}`;
  const previewIsCurrent = preview !== null && previewedText === textKey;

  function applyTemplate(templateId: string) {
    const template = templates.find((t) => t.id === templateId);
    if (!template) return;
    setSelectedTemplateId(templateId);
    setSubject(template.subject);
    setBody(templateHtmlToPlainText(template.body));
  }

  function showPreview(previewCandidateId?: string) {
    startTransition(async () => {
      setPreviewError(null);
      const result = await previewBulkCandidateEmail({ candidateIds, subject, body, previewCandidateId });
      if (!result.ok) {
        setPreview(null);
        setPreviewError(result.error);
        return;
      }
      setPreview(result);
      setPreviewedText(textKey);
    });
  }

  function send() {
    startTransition(async () => {
      const result = await sendBulkCandidateEmail({
        candidateIds,
        subject,
        body,
        batchId: batchId.current,
      });
      if (!result.success) {
        toast.error(result.error ?? t("sendFailed"));
        return;
      }
      const skipped = skippedSummary(result.skipped, t);
      const base =
        result.failed > 0
          ? t("partialSend", { sent: result.sent, failed: result.failed })
          : result.sent === result.queued
            ? t("sent", { count: result.sent })
            : t("queued", { count: result.queued });
      toast.success(skipped.length > 0 ? `${base} ${skipped.join(" ")}` : base);
      batchId.current = crypto.randomUUID();
      setPreview(null);
      setPreviewedText(null);
      onOpenChange(false);
      setSubject("");
      setBody("");
      setSelectedTemplateId("");
      onSent();
      router.refresh();
    });
  }

  return (
    <SidePanel
        open={open}
        onOpenChange={onOpenChange}
        title={t("title", { count: candidateIds.length })}
        description={t("variablesHint", { example: "{{candidate_first_name}}" })}
        dirty={open && (subject.trim() !== "" || body.trim() !== "")}
        footer={
          <>
            <SidePanelClose>
              <Button variant="outline" disabled={isPending}>
                {t("cancel")}
              </Button>
            </SidePanelClose>
            <Button
              variant="outline"
              onClick={() => showPreview(preview?.sample?.candidateId)}
              disabled={isPending || !subject.trim() || !body.trim()}
            >
              {t("preview")}
            </Button>
            <Button
              onClick={send}
              disabled={isPending || !previewIsCurrent || (preview?.recipients.length ?? 0) === 0}
            >
              {isPending ? t("sending") : t("sendToCount", { count: preview?.recipients.length ?? 0 })}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {usableTemplates.length > 0 ? (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-[13px] font-medium tracking-tight text-foreground/90">
                  {t("startFromTemplate")}
                </p>
                {selectedTemplateId ? (
                  <span className="text-xs text-muted-foreground">{t("templateLoaded")}</span>
                ) : null}
              </div>
              <Select value={selectedTemplateId || undefined} onValueChange={applyTemplate}>
                <SelectTrigger aria-label={t("startFromTemplate")} className="w-full">
                  <SelectValue placeholder={t("chooseTemplate")} />
                </SelectTrigger>
                <SelectContent>
                  {usableTemplates.map((template) => (
                    <SelectItem key={template.id} value={template.id}>
                      {template.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-2">
            <label
              htmlFor="bulk-subject"
              className="text-[13px] font-medium tracking-tight text-foreground/90"
            >
              {t("subject")}
            </label>
            <Input
              id="bulk-subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={t("subjectPlaceholder", { variable: "{{job_title}}" })}
            />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="bulk-body"
              className="text-[13px] font-medium tracking-tight text-foreground/90"
            >
              {t("message")}
            </label>
            <Textarea
              id="bulk-body"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={t("messagePlaceholder", { variable: "{{candidate_first_name}}" })}
              className="min-h-44"
            />
            <div className="flex flex-wrap gap-1.5 pt-1">
              {BULK_VARIABLES.map((variable) => (
                <button
                  key={variable.key}
                  type="button"
                  onClick={() =>
                    setBody((current) =>
                      `${current}${current && !current.endsWith(" ") ? " " : ""}{{${variable.key}}}`,
                    )
                  }
                  className="cursor-pointer rounded-[6px] bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground transition hover:bg-accent hover:text-accent-foreground"
                  title={tVariables(variable.labelKey)}
                >
                  {`{{${variable.key}}}`}
                </button>
              ))}
            </div>
          </div>

          {previewError ? <p role="alert" className="text-sm text-destructive">{previewError}</p> : null}
          {preview ? (
            <section aria-label={t("previewTitle")} className="space-y-3 rounded-xl border bg-muted/30 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[13px] font-medium">{t("previewTitle")}</p>
                {preview.recipients.length > 1 ? (
                  <Select
                    value={preview.sample?.candidateId}
                    onValueChange={(value) => showPreview(value)}
                  >
                    <SelectTrigger className="w-56" aria-label={t("previewRecipient")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {preview.recipients.map((recipient) => (
                        <SelectItem key={recipient.id} value={recipient.id}>
                          {recipient.name || recipient.email}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
              </div>
              {preview.sample ? (
                <div className="space-y-2 text-sm">
                  <p className="text-xs text-muted-foreground">{t("previewTo", { name: preview.sample.name, email: preview.sample.email })}</p>
                  <p className="font-medium">{preview.sample.subject}</p>
                  <p className="whitespace-pre-line">{preview.sample.body}</p>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">{t("previewNobody")}</p>
              )}
              <p className="text-xs text-muted-foreground">
                {t("previewCount", { count: preview.recipients.length })}
                {skippedSummary(preview.skipped, t).map((line) => ` ${line}`).join("")}
              </p>
              {!previewIsCurrent ? <p className="text-xs text-warning-clay">{t("previewStale")}</p> : null}
            </section>
          ) : null}
        </div>
      </SidePanel>
  );
}
