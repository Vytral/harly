"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { UnsavedChangesDialog } from "@/components/focus-mode/UnsavedChangesDialog";
import { useUnsavedChangesGuard } from "@/components/focus-mode/useUnsavedChangesGuard";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { getBrowserTimeZone } from "@/features/interviews/shared";
import { toast } from "@/lib/notification-island/toast";

import { announceInvitationChange } from "./invitation-events";
import { DaySlots } from "./DaySlots";
import { defaultTemplateAction } from "./dialog-actions";
import {
  createInvitationAction,
  invitationFormDataAction,
  previewSlotsAction,
  updateInvitationAction,
} from "./invitation-actions";
import type { InvitationView, SchedulingErrorCode, SlotPreview } from "./invitation-shared";
import type { BookingRules } from "./rules";
import { EMPTY_RULES, formOf, Labelled, RulesFields, rulesOf, selectClass, type RulesForm } from "./RulesFields";
import { TimeZones } from "./TimeZones";
import { useViewerTimeZone } from "@/lib/date-hydration";

/** The same limit the service enforces. */
const MAX_OFFERED = 10;

export type InviteApplication = { applicationId: string; jobTitle: string };

/**
 * "Let the candidate choose a time". With `invitation` it changes that one and
 * keeps its link. Closing it with changes asks first.
 */
export function InviteToInterviewDialog({
  applications,
  invitation,
  trigger,
  open: controlled,
  onOpenChange,
  onDone,
}: {
  applications: InviteApplication[];
  invitation?: InvitationView;
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onDone?: () => void;
}) {
  const t = useTranslations("features.scheduling.invitations");
  const [own, setOwn] = useState(false);
  const [dirty, setDirty] = useState(false);
  const open = controlled ?? own;
  const { confirmDiscard, discardDialogProps } = useUnsavedChangesGuard(open && dirty);
  const setOpen = onOpenChange ?? setOwn;
  const change = async (next: boolean) => {
    if (!next && !(await confirmDiscard())) return;
    setDirty(false);
    setOpen(next);
  };
  return (
    <>
      <Dialog open={open} onOpenChange={change}>
        {trigger ? <DialogTrigger asChild>{trigger}</DialogTrigger> : null}
        <DialogContent size="lg" className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t(invitation ? "changeTitle" : "inviteTitle")}</DialogTitle>
            <DialogDescription>{t("inviteDescription")}</DialogDescription>
          </DialogHeader>
          {open ? (
            <InviteForm
              applications={applications}
              invitation={invitation}
              offer={Boolean(invitation?.offeredSlots)}
              onDirtyChange={setDirty}
              onDone={() => {
                setDirty(false);
                setOpen(false);
                onDone?.();
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <UnsavedChangesDialog {...discardDialogProps} />
    </>
  );
}

/**
 * The invitation form. `offer` offers chosen times only, optionally holding
 * them; otherwise the candidate sees every free one.
 */
export function InviteForm({
  applications,
  invitation,
  offer,
  onDirtyChange,
  onDone,
}: {
  applications: InviteApplication[];
  invitation?: InvitationView;
  offer: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onDone: () => void;
}) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.scheduling.invitations");
  const d = useTranslations("features.scheduling.dialog");
  const locale = useLocale();
  const zone = getBrowserTimeZone();
  const [applicationId, setApplicationId] = useState(invitation?.applicationId ?? applications[0]?.applicationId ?? "");
  const [templateId, setTemplateId] = useState(invitation?.templateId ?? "");
  const [form, setForm] = useState<RulesForm>(invitation ? formOf(invitation.rules) : EMPTY_RULES);
  const [base, setBase] = useState<BookingRules | undefined>(invitation?.rules);
  const [data, setData] = useState<{
    members: { userId: string; name: string }[];
    templates: { id: string; name: string; rules: Record<string, unknown> }[];
  }>();
  const [preview, setPreview] = useState<SlotPreview>();
  const [offered, setOffered] = useState<string[]>(invitation?.offeredSlots ?? []);
  const [hold, setHold] = useState(invitation ? invitation.holdsTimes : true);
  const [error, setError] = useState<SchedulingErrorCode | "failed">();
  const [busy, setBusy] = useState(false);
  const touched = useRef(false);

  function touch() {
    touched.current = true;
    onDirtyChange?.(true);
  }

  useEffect(() => {
    let live = true;
    invitationFormDataAction()
      .then((result) => {
        if (!live) return;
        if (result.ok) setData(result.data);
        else setError(result.error);
      })
      .catch(() => live && setError("failed"));
    return () => {
      live = false;
    };
  }, []);

  function applyTemplate(id: string) {
    setTemplateId(id);
    const chosen = data?.templates.find((entry) => entry.id === id)?.rules as BookingRules | undefined;
    setBase(chosen);
    setForm(chosen ? formOf(chosen) : EMPTY_RULES);
    setPreview(undefined);
  }

  // The stage's type, else the job's, until the person chooses something themselves.
  useEffect(() => {
    if (invitation || !data || !applicationId || touched.current) return;
    let live = true;
    defaultTemplateAction(applicationId).then(
      (result) => {
        if (live && result.ok && !touched.current) applyTemplate(result.data ?? "");
      },
      () => {},
    );
    return () => {
      live = false;
    };
    // `applyTemplate` only reads `data`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applicationId, data, invitation]);

  function update(change: Partial<RulesForm>) {
    touch();
    setForm((current) => ({ ...current, ...change }));
    setPreview(undefined);
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch {
      setError("failed");
    } finally {
      setBusy(false);
    }
  }

  const rules = () => rulesOf(form, base);

  const check = () =>
    run(async () => {
      const result = await previewSlotsAction({
        applicationId,
        rules: rules(),
        invitationId: invitation?.id,
        all: offer,
      });
      if (result.ok) setPreview(result.data);
      else setError(result.error);
    });

  const offering = () =>
    offer
      ? { offeredSlots: offered.map((start) => ({ start, end: start })), holdSlots: hold }
      : { offeredSlots: null };

  const submit = (sendEmail: boolean) =>
    run(async () => {
      if (invitation) {
        const result = await updateInvitationAction(invitation.id, { rules: rules(), ...offering(), sendEmail });
        if (!result.ok) return setError(result.error);
        toast.success(t(result.data.emailSent === false ? "savedEmailPending" : "saved"));
      } else {
        const result = await createInvitationAction({
          applicationId,
          templateId: templateId || null,
          rules: rules(),
          ...offering(),
          sendEmail,
        });
        if (!result.ok) return setError(result.error);
        const { created, emailSent, invitation: made } = result.data;
        if (!created) toast.info(t("alreadyOpen"));
        else if (sendEmail) toast.success(t(emailSent ? "sent" : "savedEmailPending"));
        if (!sendEmail && made.bookingUrl) {
          // The invitation exists whether or not the clipboard takes the link.
          await navigator.clipboard.writeText(made.bookingUrl).then(
            () => toast.success(t("linkCopied")),
            () => toast.error(t("copyFailed")),
          );
        }
      }
      announceInvitationChange();
      onDone();
    });

  const hasPeople = Boolean(applicationId) && form.everyone.length + form.oneOf.length > 0;
  const ready = hasPeople && (!offer || offered.length > 0);
  const time = new Intl.DateTimeFormat(locale, { timeZone: viewerZone, dateStyle: "medium", timeStyle: "short" });
  const toggle = (iso: string) => {
    touch();
    setOffered((current) =>
      current.includes(iso) ? current.filter((entry) => entry !== iso) : [...current, iso].sort(),
    );
  };

  return (
    <div className="space-y-4">
      {!invitation && applications.length > 1 ? (
        <Labelled label={t("fields.application")}>
          <select
            className={selectClass}
            value={applicationId}
            onChange={(event) => {
              setApplicationId(event.target.value);
              setOffered([]);
              setPreview(undefined);
            }}
          >
            {applications.map((application) => (
              <option key={application.applicationId} value={application.applicationId}>{application.jobTitle}</option>
            ))}
          </select>
        </Labelled>
      ) : null}
      {!invitation && data?.templates.length ? (
        <Labelled label={t("fields.template")}>
          <select
            className={selectClass}
            value={templateId}
            onChange={(event) => {
              touch();
              applyTemplate(event.target.value);
            }}
          >
            <option value="">{t("noTemplate")}</option>
            {data.templates.map((template) => (
              <option key={template.id} value={template.id}>{template.name}</option>
            ))}
          </select>
        </Labelled>
      ) : null}

      <RulesFields form={form} update={update} members={data?.members ?? []} />

      <div className="space-y-2 rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm">
        <p className="text-soft-ink">{t("calendarNote")}</p>
        <Button type="button" variant="outline" size="sm" className="h-auto min-h-9 whitespace-normal" disabled={!hasPeople || busy} onClick={check}>
          {t("checkTimes")}
        </Button>
        <div role="status" className="space-y-1">
          {preview ? (
            <>
              <p className="font-medium text-near-ink">
                {preview.count ? t("previewCount", { count: preview.count }) : t("previewNone")}
              </p>
              {!offer && preview.slots.length ? (
                <details>
                  <summary className="cursor-pointer text-soft-ink">{t("viewTimes")}</summary>
                  <ul className="mt-1 max-h-32 overflow-y-auto tabular-nums text-near-ink">
                    {preview.slots.map((slot) => (
                      <li key={slot}>{time.format(new Date(slot))}</li>
                    ))}
                  </ul>
                </details>
              ) : null}
              <ul className="space-y-0.5 text-soft-ink">
                {preview.people.map((person) => {
                  const notes = [
                    person.reason ? t(`reasons.${person.reason}`) : null,
                    // With a private feed of their own, say what that shows.
                      person.notShared && (!person.calendar || person.calendar === "harly_only_not_connected")
                      ? t("calendarNotShared")
                      : person.calendar
                        ? t(`calendarUse.${person.calendar}`)
                        : null,
                    person.usingDefaultHours ? t("defaultHours") : null,
                  ].filter(Boolean);
                  return notes.length ? (
                    <li key={person.userId}>{`${person.name}: ${notes.join(", ")}`}</li>
                  ) : null;
                })}
              </ul>
            </>
          ) : null}
        </div>
        {offer && preview ? (
          <DaySlots
            slots={preview.slots}
            timeZone={zone}
            selected={offered}
            onToggle={toggle}
            multiple
            full={offered.length >= MAX_OFFERED}
          />
        ) : null}
      </div>

      {offer ? (
        <div className="space-y-3 rounded-[var(--radius-inner)] bg-card-inset p-3">
          <h4 className="text-sm font-medium text-near-ink" aria-live="polite">
            {d("offeredCount", { count: offered.length, max: MAX_OFFERED })}
          </h4>
          {offered.length === 0 ? <p className="text-sm text-soft-ink">{d("offeredNone")}</p> : null}
          <ul className="space-y-2">
            {offered.map((iso) => (
              <li key={iso} className="rounded-[var(--radius-inner)] bg-card p-3">
                <div className="mb-1.5 flex items-start justify-between gap-2">
                  <span className="min-w-0 text-sm font-medium tabular-nums text-near-ink">{time.format(new Date(iso))}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8 shrink-0"
                    aria-label={d("removeTime", { time: time.format(new Date(iso)) })}
                    onClick={() => toggle(iso)}
                  >
                    <X className="size-4" />
                  </Button>
                </div>
                <TimeZones
                  instant={iso}
                  rows={[
                    { key: "you", label: d("you"), timeZone: zone },
                    ...(preview?.people.map((person) => ({
                      key: person.userId,
                      label: person.name,
                      timeZone: person.timeZone,
                    })) ?? []),
                    ...(preview ? [{ key: "candidate", label: d("candidate"), timeZone: preview.candidateTimeZone }] : []),
                  ]}
                />
              </li>
            ))}
          </ul>
          <label className="flex items-start gap-3 text-sm">
            <Checkbox
              checked={hold}
              className="mt-0.5"
              onCheckedChange={(checked) => {
                touch();
                setHold(checked === true);
              }}
            />
            <span className="space-y-0.5">
              <span className="block font-medium text-near-ink">{d("hold")}</span>
              <span className="block text-soft-ink">{d("holdHint")}</span>
            </span>
          </label>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-danger-rust">{t(`errors.${error}`)}</p>
      ) : null}

      <DialogFooter className="flex-wrap">
        <Button type="button" variant="outline" className="h-auto min-h-10 whitespace-normal" disabled={!ready || busy} onClick={() => submit(false)}>
          {t(invitation ? "save" : "copyOnly")}
        </Button>
        <Button type="button" className="h-auto min-h-10 whitespace-normal" disabled={!ready || busy} onClick={() => submit(true)}>
          {t(invitation ? "saveAndSend" : "send")}
        </Button>
      </DialogFooter>
    </div>
  );
}
