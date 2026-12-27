"use client";

import { useEffect, useEffectEvent, useId, useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useReturnFocus } from "@/components/ui/return-focus";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { RejectionEmailDelayField } from "@/features/email-outbox/RejectionEmailDelayField";
import { templateHtmlToPlainText } from "@/features/email-templates/plain-text";
import { stageLabel } from "@/features/pipeline/stage-label";
import { getRejectDialogDataAction, type RejectDialogData } from "@/features/rejection-reasons/actions";
import { BUILT_IN_REJECTION_TEMPLATE } from "@/features/rejection-reasons/shared";
import type { RejectionEmailDelayHours } from "@/lib/email/rejection-delay";

import { getBulkOptionsAction, previewBulkAction, startBulkAction, type BulkOptions } from "./actions";
import type { BulkActionKind, BulkErrorCode, BulkParams, BulkPreview, BulkSelection } from "./types";

export type BulkRequest = {
  action: BulkActionKind;
  selection: BulkSelection;
  /** Move only: the open stages of the pipeline's job. */
  stages?: { id: string; name: string }[];
  /** Email only: sent from the talent pool, so consent applies. */
  talentPool?: boolean;
};

const NO_OWNER = "__none__";

/**
 * One background action on many people: choose what to do, review who it
 * applies to and who is left out, then start. Nothing changes before the last
 * button.
 */
export function BulkDialog({
  request,
  onClose,
  onStarted,
}: {
  request: BulkRequest | null;
  onClose: () => void;
  onStarted: (operationId: string) => void;
}) {
  const focus = useReturnFocus();
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="lg"
        className="max-h-[90dvh] overflow-y-auto"
        onOpenAutoFocus={focus.remember}
        onCloseAutoFocus={focus.restore}
      >
        {request ? <Body request={request} onClose={onClose} onStarted={onStarted} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Body({
  request,
  onClose,
  onStarted,
}: {
  request: BulkRequest;
  onClose: () => void;
  onStarted: (operationId: string) => void;
}) {
  const { action, selection } = request;
  const tStages = useTranslations("labels.pipeline.stages");
  const t = useTranslations("features.bulk.dialog");
  const tError = useTranslations("features.bulk.error");
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<BulkErrorCode | "generic" | null>(null);
  const [preview, setPreview] = useState<{ value: BulkPreview; params: BulkParams; key: string } | null>(null);
  const [emailChoice, setEmailChoice] = useState<boolean | null>(null);

  const [stageId, setStageId] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [label, setLabel] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [reasonCode, setReasonCode] = useState("");
  const [note, setNote] = useState("");
  const [sendEmail, setSendEmail] = useState(true);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [delay, setDelay] = useState<RejectionEmailDelayHours>(0);
  const [rejectData, setRejectData] = useState<RejectDialogData | null>(null);
  const [options, setOptions] = useState<BulkOptions | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (action === "reject") {
      void getRejectDialogDataAction().then((result) => {
        if (cancelled) return;
        if (!result.ok) return setError("generic");
        setRejectData(result.data);
        setTemplateId(result.data.defaultTemplateId);
      });
    }
    if (action === "owner" || action === "email" || (action === "move" && !request.stages)) {
      void getBulkOptionsAction(action, selection).then((result) => {
        if (!cancelled) setOptions(result);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [action, selection, request.stages]);

  // Nothing to choose: go straight to the preview.
  const shown = useEffectEvent(show);
  useEffect(() => {
    if (action !== "pool" && action !== "poolRemove") return;
    let cancelled = false;
    previewBulkAction({ params: { action }, selection })
      .then((result) => {
        if (!cancelled) shown({ action }, result);
      })
      .catch(() => setError("generic"));
    return () => {
      cancelled = true;
    };
  }, [action, selection]);

  const template = templateId ?? BUILT_IN_REJECTION_TEMPLATE;

  function params(includeSentOffers = false): BulkParams | null {
    switch (action) {
      case "move":
        return stageId ? { action, toStageId: stageId } : null;
      case "owner":
        return ownerId ? { action, ownerId: ownerId === NO_OWNER ? null : ownerId } : null;
      case "tag":
        return label.trim() ? { action, label: label.trim() } : null;
      case "pool":
      case "poolRemove":
        return { action };
      case "email":
        return subject.trim() && body.trim()
          ? { action, subject, body, talentPool: request.talentPool }
          : null;
      case "reject":
        return reasonCode
          ? {
              action,
              reasonCode,
              note: note.trim() || undefined,
              sendEmail,
              includeSentOffers,
              ...(sendEmail
                ? {
                    templateId: template === BUILT_IN_REJECTION_TEMPLATE ? null : template,
                    emailDelayHours: delay,
                  }
                : {}),
            }
          : null;
    }
  }

  function show(next: BulkParams, result: Awaited<ReturnType<typeof previewBulkAction>>) {
    if (!result.ok) return setError(result.error);
    // One key a preview: a double click starts it once.
    setPreview({ value: result.value, params: next, key: crypto.randomUUID() });
    setEmailChoice(null);
  }

  function review(next = params()) {
    if (!next) return;
    setError(null);
    startTransition(async () => {
      try {
        show(next, await previewBulkAction({ params: next, selection }));
      } catch {
        setError("generic");
      }
    });
  }

  const byDefault = (preview?.value.email?.byDefault ?? 0) > 0;
  const emailOn = emailChoice ?? byDefault;

  function start() {
    if (!preview) return;
    const chosen =
      preview.params.action === "move" && preview.value.email?.ifAsked
        ? // Untouched leaves it to the rule in force when each one moves.
          { ...preview.params, notifyCandidate: emailOn && byDefault ? undefined : emailOn }
        : preview.params.action === "move"
          ? { ...preview.params, notifyCandidate: false }
          : preview.params;
    setError(null);
    startTransition(async () => {
      try {
        const result = await startBulkAction({
          params: chosen,
          ids: preview.value.ids,
          versions: preview.value.versions,
          idempotencyKey: preview.key,
        });
        if (!result.ok) return setError(result.error);
        onStarted(result.value.operationId);
        onClose();
      } catch {
        setError("generic");
      }
    });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-10 break-words">{t(`title.${action}`)}</DialogTitle>
        <DialogDescription>{preview ? t("reviewHint") : t("chooseHint")}</DialogDescription>
      </DialogHeader>

      {error ? <Callout tone="danger">{tError(error)}</Callout> : null}

      {preview ? (
        <Review
          action={action}
          preview={preview.value}
          params={preview.params}
          emailOn={emailOn}
          onEmail={setEmailChoice}
          onIncludeSentOffers={(include) => review(params(include))}
          pending={pending}
        />
      ) : (
        <form
          id={`${ids}-form`}
          className="min-w-0 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            review();
          }}
        >
          {action === "move" && !request.stages && options && options.stages.length === 0 ? (
            <Callout tone="info">{t("moveNeedsOneJob")}</Callout>
          ) : action === "move" ? (
            <Choice
              id={`${ids}-stage`}
              label={t("stage")}
              placeholder={request.stages || options ? t("chooseStage") : t("loading")}
              value={stageId}
              onChange={setStageId}
              options={(
                request.stages ??
                (options?.stages ?? []).map((stage) => ({ ...stage, name: stageLabel(stage.name, tStages) }))
              ).map((stage) => ({ value: stage.id, label: stage.name }))}
            />
          ) : null}
          {action === "owner" ? (
            <Choice
              id={`${ids}-owner`}
              label={t("owner")}
              placeholder={options ? t("chooseOwner") : t("loading")}
              value={ownerId}
              onChange={setOwnerId}
              options={[
                { value: NO_OWNER, label: t("noOwner") },
                ...(options?.owners ?? []).map((owner) => ({ value: owner.userId, label: owner.name })),
              ]}
            />
          ) : null}
          {action === "tag" ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${ids}-tag`}>{t("tag")}</Label>
              <Input id={`${ids}-tag`} value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} />
            </div>
          ) : null}
          {action === "reject" ? (
            <>
              <Choice
                id={`${ids}-reason`}
                label={t("reason")}
                placeholder={rejectData ? t("chooseReason") : t("loading")}
                value={reasonCode}
                onChange={setReasonCode}
                options={(rejectData?.reasons ?? []).map((r) => ({ value: r.code, label: r.label }))}
              />
              <div className="space-y-1.5">
                <Label htmlFor={`${ids}-note`}>{t("note")}</Label>
                <Textarea id={`${ids}-note`} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor={`${ids}-send`} className="min-w-0 break-words">{t("sendEmail")}</Label>
                <Switch id={`${ids}-send`} checked={sendEmail} onCheckedChange={setSendEmail} />
              </div>
              {sendEmail ? (
                <>
                  <Choice
                    id={`${ids}-template`}
                    label={t("template")}
                    value={template}
                    onChange={setTemplateId}
                    options={[
                      ...(rejectData?.templates ?? []).map((r) => ({ value: r.id, label: r.name })),
                      { value: BUILT_IN_REJECTION_TEMPLATE, label: t("builtIn") },
                    ]}
                  />
                  <RejectionEmailDelayField value={delay} onChange={setDelay} />
                </>
              ) : null}
            </>
          ) : null}
          {action === "email" ? (
            <>
              {options?.templates.length ? (
                <Choice
                  id={`${ids}-from`}
                  label={t("startFromTemplate")}
                  placeholder={t("chooseTemplate")}
                  value=""
                  onChange={(id) => {
                    const chosen = options.templates.find((item) => item.id === id);
                    if (!chosen) return;
                    setSubject(chosen.subject);
                    setBody(templateHtmlToPlainText(chosen.body));
                  }}
                  options={options.templates.map((item) => ({ value: item.id, label: item.name }))}
                />
              ) : null}
              <div className="space-y-1.5">
                <Label htmlFor={`${ids}-subject`}>{t("subject")}</Label>
                <Input id={`${ids}-subject`} value={subject} maxLength={300} onChange={(e) => setSubject(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${ids}-body`}>{t("message")}</Label>
                <Textarea
                  id={`${ids}-body`}
                  rows={6}
                  maxLength={10_000}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  aria-describedby={`${ids}-variables`}
                />
                <p id={`${ids}-variables`} className="text-[12.5px] break-words text-soft-ink">
                  {t("variablesHint", { example: "{{candidate_first_name}}" })}
                </p>
              </div>
            </>
          ) : null}
        </form>
      )}

      <DialogFooter className="sm:flex-wrap">
        {preview && action !== "pool" && action !== "poolRemove" ? (
          <Button type="button" variant="ghost" disabled={pending} onClick={() => setPreview(null)}>
            {t("back")}
          </Button>
        ) : null}
        <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
          {t("cancel")}
        </Button>
        {preview ? (
          <Button
            type="button"
            variant={action === "reject" ? "destructive" : "default"}
            disabled={pending || preview.value.eligible === 0}
            onClick={start}
          >
            {pending ? <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
            {t(`confirm.${action}`, { count: preview.value.eligible })}
          </Button>
        ) : (
          <Button type="submit" form={`${ids}-form`} disabled={pending || !params()}>
            {pending ? <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}
            {t("review")}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

function Choice({
  id,
  label,
  placeholder,
  value,
  onChange,
  options,
}: {
  id: string;
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent position="popper">
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function Review({
  action,
  preview,
  params,
  emailOn,
  onEmail,
  onIncludeSentOffers,
  pending,
}: {
  action: BulkActionKind;
  preview: BulkPreview;
  params: BulkParams;
  emailOn: boolean;
  onEmail: (on: boolean) => void;
  onIncludeSentOffers: (include: boolean) => void;
  pending: boolean;
}) {
  const t = useTranslations("features.bulk.dialog");
  const tReason = useTranslations("features.bulk.reason");
  const ids = useId();
  const { email } = preview;
  const emailed =
    !email ? 0 : action === "move" ? (emailOn ? (email.byDefault || email.ifAsked) : 0) : email.byDefault;
  const delay = params.action === "reject" ? (params.emailDelayHours ?? 0) : 0;

  return (
    <div className="min-w-0 space-y-3 text-sm break-words" aria-live="polite">
      <p className="font-medium text-near-ink">
        {t("eligible", { eligible: preview.eligible, total: preview.total })}
      </p>

      {preview.skipped.length > 0 ? (
        <ul className="divide-y divide-hairline rounded-[var(--radius-inner)] bg-card-inset px-3">
          {preview.skipped.map((skip) => (
            <li key={skip.reason} className="py-2">
              <p className="text-near-ink">
                {t("skipped", { count: skip.count, reason: tReason(skip.reason) })}
              </p>
              {skip.names.length > 0 ? (
                <details>
                  <summary className="min-h-6 cursor-pointer rounded text-small text-soft-ink outline-none focus-visible:ring-2 focus-visible:ring-near-ink">
                    {t("show")}
                  </summary>
                  <p className="text-small text-soft-ink">
                    {skip.names.join(", ")}
                    {skip.count > skip.names.length
                      ? ` ${t("andMore", { count: skip.count - skip.names.length })}`
                      : ""}
                  </p>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {params.action === "reject" && preview.sentOffers > 0 ? (
        <div className="flex items-start gap-2">
          <Checkbox
            id={`${ids}-offers`}
            checked={Boolean(params.includeSentOffers)}
            disabled={pending}
            onCheckedChange={(value) => onIncludeSentOffers(value === true)}
          />
          <Label htmlFor={`${ids}-offers`} className="min-w-0 leading-5">
            {t("includeSentOffers", { count: preview.sentOffers })}
          </Label>
        </div>
      ) : null}

      {action === "move" && email && email.ifAsked > 0 ? (
        <div className="flex items-start gap-2">
          <Checkbox id={`${ids}-email`} checked={emailOn} onCheckedChange={(value) => onEmail(value === true)} />
          <Label htmlFor={`${ids}-email`} className="min-w-0 leading-5">
            {t("emailCandidates", { count: email.byDefault || email.ifAsked })}
          </Label>
        </div>
      ) : null}

      {email ? (
        <ul className="space-y-1 text-soft-ink">
          <li>{emailed > 0 ? t("emailSend", { count: emailed }) : t("emailNone")}</li>
          {emailed > 0 && delay > 0 ? <li>{t("emailDelay", { hours: delay })}</li> : null}
          {emailed > 0 && email.blocked > 0 ? <li>{t("emailBlocked", { count: email.blocked })}</li> : null}
        </ul>
      ) : null}
      {preview.interviews > 0 ? <p className="text-soft-ink">{t("interviews", { count: preview.interviews })}</p> : null}
      {preview.busy > 0 ? <Callout tone="warning">{t("busy", { count: preview.busy })}</Callout> : null}

      {preview.sample ? (
        <div className="space-y-1 rounded-[var(--radius-inner)] bg-card-inset p-3">
          <p className="text-small text-soft-ink">{t("sampleFor", { name: preview.sample.name })}</p>
          <p className="font-medium text-near-ink">{preview.sample.subject}</p>
          <p className="max-h-40 overflow-y-auto whitespace-pre-line text-soft-ink">{preview.sample.body}</p>
        </div>
      ) : null}
    </div>
  );
}
