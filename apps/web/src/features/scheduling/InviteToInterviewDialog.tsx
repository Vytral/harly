"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";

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
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { interviewModeTitle, interviewTypeTitle } from "@/features/interviews/shared";
import { toast } from "@/lib/notification-island/toast";

import {
  createInvitationAction,
  invitationFormDataAction,
  previewSlotsAction,
  updateInvitationAction,
} from "./invitation-actions";
import type { InvitationView, SchedulingErrorCode, SlotPreview } from "./invitation-shared";
import type { BookingRules } from "./rules";

export type InviteApplication = { applicationId: string; jobTitle: string };

type Form = {
  type: BookingRules["type"];
  mode: BookingRules["mode"];
  durationMins: number;
  everyone: string[];
  oneOf: string[];
  horizonDays: number;
  noticeHours: number;
  bufferBeforeMins: number;
  bufferAfterMins: number;
  expiryDays: number;
  publicName: string;
  location: string;
  message: string;
  showNames: boolean;
};

const EMPTY: Form = {
  type: "screening",
  mode: "video",
  durationMins: 45,
  everyone: [],
  oneOf: [],
  horizonDays: 14,
  noticeHours: 24,
  bufferBeforeMins: 0,
  bufferAfterMins: 15,
  expiryDays: 14,
  publicName: "",
  location: "",
  message: "",
  showNames: true,
};

function formOf(rules: BookingRules): Form {
  return {
    type: rules.type,
    mode: rules.mode,
    durationMins: rules.durationMins,
    everyone: rules.groups.filter((g) => g.mode === "all").flatMap((g) => g.userIds),
    oneOf: rules.groups.filter((g) => g.mode === "one").flatMap((g) => g.userIds),
    horizonDays: rules.horizonDays,
    noticeHours: Math.round(rules.minNoticeMins / 60),
    bufferBeforeMins: rules.bufferBeforeMins,
    bufferAfterMins: rules.bufferAfterMins,
    expiryDays: rules.expiryDays,
    publicName: rules.publicName ?? "",
    location: rules.location ?? "",
    message: rules.candidateMessage ?? "",
    showNames: rules.showInterviewerNames,
  };
}

/** `base` keeps what the form does not edit: observers, extra groups, reminders. */
function rulesOf(form: Form, base?: BookingRules) {
  const observers = base?.groups.flatMap((g) => g.observerIds) ?? [];
  const groups = [
    ...(form.everyone.length ? [{ mode: "all" as const, userIds: form.everyone }] : []),
    ...(form.oneOf.length ? [{ mode: "one" as const, userIds: form.oneOf }] : []),
  ].map((group, index) => ({
    ...group,
    observerIds:
      index === 0 ? observers.filter((id) => !form.everyone.includes(id) && !form.oneOf.includes(id)) : [],
  }));
  return {
    ...base,
    v: 1 as const,
    type: form.type,
    mode: form.mode,
    durationMins: form.durationMins,
    horizonDays: form.horizonDays,
    minNoticeMins: form.noticeHours * 60,
    bufferBeforeMins: form.bufferBeforeMins,
    bufferAfterMins: form.bufferAfterMins,
    expiryDays: form.expiryDays,
    publicName: form.publicName.trim() || null,
    location: form.location.trim() || null,
    candidateMessage: form.message.trim() || null,
    showInterviewerNames: form.showNames,
    groups,
  };
}

const field =
  "h-10 w-full min-w-0 rounded-[var(--radius-btn)] border border-hairline bg-card px-3 text-sm text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block min-w-0 space-y-1.5 text-sm font-medium text-near-ink">
      <span className="block [overflow-wrap:anywhere] hyphens-auto">{label}</span>
      {children}
    </label>
  );
}

/**
 * "Let the candidate choose a time". With `invitation` it changes that one and
 * keeps its link.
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
  const open = controlled ?? own;
  const setOpen = onOpenChange ?? setOwn;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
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
            onDone={() => {
              setOpen(false);
              onDone?.();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function InviteForm({
  applications,
  invitation,
  onDone,
}: {
  applications: InviteApplication[];
  invitation?: InvitationView;
  onDone: () => void;
}) {
  const t = useTranslations("features.scheduling.invitations");
  const labels = useTranslations("labels.interviews");
  const locale = useLocale();
  const [applicationId, setApplicationId] = useState(invitation?.applicationId ?? applications[0]?.applicationId ?? "");
  const [templateId, setTemplateId] = useState(invitation?.templateId ?? "");
  const [form, setForm] = useState<Form>(invitation ? formOf(invitation.rules) : EMPTY);
  const [base, setBase] = useState<BookingRules | undefined>(invitation?.rules);
  const [data, setData] = useState<{
    members: { userId: string; name: string }[];
    templates: { id: string; name: string; rules: Record<string, unknown> }[];
  }>();
  const [preview, setPreview] = useState<SlotPreview>();
  const [error, setError] = useState<SchedulingErrorCode | "failed">();
  const [busy, setBusy] = useState(false);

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

  function update(change: Partial<Form>) {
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
      const result = await previewSlotsAction({ applicationId, rules: rules(), invitationId: invitation?.id });
      if (result.ok) setPreview(result.data);
      else setError(result.error);
    });

  const submit = (sendEmail: boolean) =>
    run(async () => {
      if (invitation) {
        const result = await updateInvitationAction(invitation.id, { rules: rules(), sendEmail });
        if (!result.ok) return setError(result.error);
        toast.success(t(result.data.emailSent === false ? "savedEmailPending" : "saved"));
      } else {
        const result = await createInvitationAction({
          applicationId,
          templateId: templateId || null,
          rules: rules(),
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
      onDone();
    });

  const people = (key: "everyone" | "oneOf", other: "everyone" | "oneOf") => (
    <fieldset className="min-w-0 space-y-1.5">
      <legend className="mb-1.5 text-sm font-medium text-near-ink">{t(key)}</legend>
      <div className="max-h-40 space-y-1 overflow-y-auto rounded-[var(--radius-inner)] bg-card-inset p-2">
        {data?.members.map((member) => (
          <label key={member.userId} className="flex min-h-9 items-center gap-2 text-sm text-near-ink">
            <Checkbox
              checked={form[key].includes(member.userId)}
              onCheckedChange={(checked) =>
                update({
                  [key]: checked
                    ? [...form[key], member.userId]
                    : form[key].filter((id) => id !== member.userId),
                  [other]: form[other].filter((id) => id !== member.userId),
                })
              }
            />
            <span className="min-w-0 [overflow-wrap:anywhere]">{member.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );

  const number = (key: "durationMins" | "horizonDays" | "noticeHours" | "bufferBeforeMins" | "bufferAfterMins" | "expiryDays", min: number, max: number) => (
    <Labelled label={t(`fields.${key}`)}>
      <Input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={Number.isNaN(form[key]) ? "" : form[key]}
        onChange={(event) => update({ [key]: event.target.valueAsNumber })}
      />
    </Labelled>
  );

  const ready = Boolean(applicationId) && form.everyone.length + form.oneOf.length > 0;
  const time = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });

  return (
    <div className="space-y-4">
      {!invitation && applications.length > 1 ? (
        <Labelled label={t("fields.application")}>
          <select className={field} value={applicationId} onChange={(event) => { setApplicationId(event.target.value); setPreview(undefined); }}>
            {applications.map((application) => (
              <option key={application.applicationId} value={application.applicationId}>{application.jobTitle}</option>
            ))}
          </select>
        </Labelled>
      ) : null}
      {!invitation && data?.templates.length ? (
        <Labelled label={t("fields.template")}>
          <select
            className={field}
            value={templateId}
            onChange={(event) => {
              setTemplateId(event.target.value);
              const template = data.templates.find((entry) => entry.id === event.target.value);
              const chosen = template?.rules as BookingRules | undefined;
              setBase(chosen);
              setForm(chosen ? formOf(chosen) : EMPTY);
              setPreview(undefined);
            }}
          >
            <option value="">{t("noTemplate")}</option>
            {data.templates.map((template) => (
              <option key={template.id} value={template.id}>{template.name}</option>
            ))}
          </select>
        </Labelled>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <Labelled label={t("fields.type")}>
          <select className={field} value={form.type} onChange={(event) => update({ type: event.target.value as Form["type"] })}>
            {(["screening", "culture_fit", "technical", "onsite", "final"] as const).map((type) => (
              <option key={type} value={type}>{interviewTypeTitle(labels, type)}</option>
            ))}
          </select>
        </Labelled>
        <Labelled label={t("fields.mode")}>
          <select className={field} value={form.mode} onChange={(event) => update({ mode: event.target.value as Form["mode"] })}>
            {(["video", "phone", "onsite"] as const).map((mode) => (
              <option key={mode} value={mode}>{interviewModeTitle(labels, mode)}</option>
            ))}
          </select>
        </Labelled>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {people("everyone", "oneOf")}
        {people("oneOf", "everyone")}
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        {number("durationMins", 5, 480)}
        {number("horizonDays", 1, 60)}
        {number("noticeHours", 0, 720)}
        {number("bufferBeforeMins", 0, 240)}
        {number("bufferAfterMins", 0, 240)}
        {number("expiryDays", 1, 60)}
      </div>

      <Labelled label={t("fields.publicName")}>
        <Input value={form.publicName} maxLength={120} onChange={(event) => update({ publicName: event.target.value })} />
      </Labelled>
      <Labelled label={t("fields.location")}>
        <Input value={form.location} maxLength={500} onChange={(event) => update({ location: event.target.value })} />
      </Labelled>
      <Labelled label={t("fields.message")}>
        <Textarea value={form.message} maxLength={2000} rows={3} onChange={(event) => update({ message: event.target.value })} />
      </Labelled>
      <label className="flex min-h-9 items-center gap-2 text-sm text-near-ink">
        <Checkbox checked={form.showNames} onCheckedChange={(checked) => update({ showNames: checked === true })} />
        {t("fields.showNames")}
      </label>

      <div className="space-y-2 rounded-[var(--radius-inner)] bg-card-inset p-3 text-sm">
        <p className="text-soft-ink">{t("calendarUnknown")}</p>
        <Button type="button" variant="outline" size="sm" disabled={!ready || busy} onClick={check}>
          {t("checkTimes")}
        </Button>
        <div role="status" className="space-y-1">
          {preview ? (
            <>
              <p className="font-medium text-near-ink">
                {preview.count ? t("previewCount", { count: preview.count }) : t("previewNone")}
              </p>
              {preview.slots.length ? (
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
      </div>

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
