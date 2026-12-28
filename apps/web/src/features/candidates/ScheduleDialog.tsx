"use client";

import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Link2, MapPin, Phone, Video } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";
import { copyText } from "@/lib/utils";

import { UnsavedChangesDialog } from "@/components/focus-mode/UnsavedChangesDialog";
import { useUnsavedChangesGuard } from "@/components/focus-mode/useUnsavedChangesGuard";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { scheduleInterview } from "@/features/interviews/actions";
import { announceInvitationChange } from "@/features/scheduling/invitation-events";
import { FreeTimes } from "@/features/scheduling/FreeTimes";
import { InviteForm } from "@/features/scheduling/InviteToInterviewDialog";
import { unshownEmailWarning } from "@/lib/email/delivery-warning";

import { availabilityQuery } from "@/features/interviews/availability-check";
import { useInterviewAvailability } from "@/features/interviews/use-interview-availability";
import { buildCalBookingLink } from "@/lib/cal/link";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { InterviewerSelect } from "./InterviewerSelect";
import { PanelSelect } from "./PanelSelect";
import {
  isSchedulable,
  type ScheduleApplicationOption,
  type ScheduleCalConfig,
  type ScheduleMemberOption,
} from "./schedule-types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { SubjectRow } from "@/components/ui/subject-row";
import { Textarea } from "@/components/ui/textarea";
import { TimeSelect } from "@/components/ui/time-select";
import {
  getBrowserTimeZone,
  INTERVIEW_TYPE_OPTIONS,
} from "@/features/interviews/shared";

export type {
  ScheduleApplicationOption,
  ScheduleCalConfig,
  ScheduleMemberOption,
} from "./schedule-types";

const TYPES = INTERVIEW_TYPE_OPTIONS;

const MODES = [
  { key: "video", labelKey: "video", icon: Video },
  { key: "phone", labelKey: "phone", icon: Phone },
  { key: "onsite", labelKey: "onsite", icon: MapPin },
] as const;

const DURATIONS = [30, 45, 60, 90] as const;

const PROVIDERS = ["auto", "zoom", "teams", "google_meet", "jitsi", "external"] as const;
type ProviderKey = (typeof PROVIDERS)[number];

type TypeKey = (typeof TYPES)[number]["key"];
type ModeKey = (typeof MODES)[number]["key"];

const TABS = ["manual", "choose", "offer"] as const;
type TabKey = (typeof TABS)[number];

/** Values of an invitation booked on the candidate's behalf. */
export type SchedulePrefill = {
  invitationId: string;
  type: TypeKey;
  mode: ModeKey;
  durationMins: number;
  interviewerId: string;
  panelIds: string[];
  location: string;
  candidateMessage: string;
};

export function ScheduleDialog({
  candidateId,
  workspaceId,
  candidateName,
  candidateEmail,
  candidateAvatarUrl = null,
  applications: allApplications,
  members,
  cal,
  trigger,
  open: controlled,
  onOpenChange,
  prefill,
  onScheduled,
}: {
  candidateId: string;
  workspaceId: string;
  candidateName: string;
  candidateEmail: string;
  candidateAvatarUrl?: string | null;
  applications: ScheduleApplicationOption[];
  members: ScheduleMemberOption[];
  cal: ScheduleCalConfig;
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Scheduling by hand in place of an open invitation, which this closes. */
  prefill?: SchedulePrefill;
  onScheduled?: () => void;
}) {
  const t = useTranslations("features.candidates.scheduleDialog");
  const td = useTranslations("features.scheduling.dialog");
  const router = useRouter();
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const [tab, setTab] = useState<TabKey>("manual");
  // Invite tabs keep what was typed while another tab is in front.
  const [visited, setVisited] = useState<TabKey[]>([]);
  const [dirtyInvite, setDirtyInvite] = useState<TabKey[]>([]);
  const [dirtyManual, setDirtyManual] = useState(false);
  // A rejected, hired or withdrawn application has no interview left to hold.
  const applications = useMemo(
    () => allApplications.filter(isSchedulable),
    [allApplications],
  );
  const [applicationId, setApplicationId] = useState(
    applications[0]?.applicationId ?? "",
  );
  const [type, setType] = useState<TypeKey>(prefill?.type ?? "screening");
  const [mode, setMode] = useState<ModeKey>(prefill?.mode ?? "video");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [durationMins, setDurationMins] = useState(String(prefill?.durationMins ?? 45));
  const [interviewerId, setInterviewerId] = useState(prefill?.interviewerId ?? "");
  const [panelIds, setPanelIds] = useState<string[]>(prefill?.panelIds ?? []);
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState(prefill?.location ?? "");
  const [provider, setProvider] = useState<ProviderKey>("auto");
  const [notes, setNotes] = useState("");
  const [candidateMessage, setCandidateMessage] = useState(prefill?.candidateMessage ?? "");
  const [sendEmail, setSendEmail] = useState(Boolean(candidateEmail.trim()));
  const [isPending, startTransition] = useTransition();

  const hasApplication = applications.length > 0;
  const selectedApplication = applications.find(
    (application) => application.applicationId === applicationId,
  );
  const hasCandidateEmail = Boolean(candidateEmail.trim());
  const memberOptions = useMemo(
    () => members.map((m: ScheduleMemberOption) => ({ ...m, image: m.image ?? null })),
    [members],
  );
  const locationLabel = useMemo(
    () => (mode === "onsite" ? t("addressLabel") : t("meetingLinkLabel")),
    [mode, t],
  );

  const calLinkAvailable = cal.enabled && Boolean(cal.bookingUrl);

  const availability = useInterviewAvailability(
    open
      ? availabilityQuery({
          date,
          time,
          durationMins: Number(durationMins),
          interviewerId,
          panelIds,
          candidateId,
        })
      : null,
  );

  function availabilityWarning(): string | null {
    if (availability.status === "invalidTime") return availability.message;
    if (availability.status === "unavailable") return t("availabilityNotChecked");
    if (availability.status !== "checked") return null;
    const { result } = availability;
    const calendarUnchecked = result.gcalAvailability === "unknown";
    const calendarCount = result.gcalBusy.length + result.feedBusy.length;
    const interviewCount = result.internalConflicts.length;
    const unchecked = String(calendarUnchecked);
    let warning: string | null = null;
    if (calendarCount > 0 && interviewCount > 0) {
      warning = t("conflictBoth", { calendarCount, interviewCount, unchecked });
    } else if (calendarCount > 0) {
      warning = t("conflictCalendar", { calendarCount, unchecked });
    } else if (interviewCount > 0) {
      warning = t("conflictInterviews", { interviewCount, unchecked });
    } else if (calendarUnchecked) {
      warning = t("calendarUnchecked");
    }
    // The candidate already has an interview then: a double booking.
    if (result.candidateConflicts.length > 0) {
      const candidateWarning = t("conflictCandidate", {
        count: result.candidateConflicts.length,
      });
      warning = warning ? `${warning} ${candidateWarning}` : candidateWarning;
    }
    if (result.feedUnchecked.length > 0) {
      const feedWarning = t("feedUnchecked", { count: result.feedUnchecked.length });
      warning = warning ? `${warning} ${feedWarning}` : feedWarning;
    }
    return warning;
  }
  const warning = availabilityWarning();

  function copyBookingLink() {
    if (!cal.bookingUrl) return;
    if (!applicationId) {
      toast.error(t("pickRole"));
      return;
    }
    const link = buildCalBookingLink({
      bookingUrl: cal.bookingUrl,
      name: candidateName,
      email: candidateEmail,
      metadata: { applicationId, candidateId, workspaceId },
    });
    void copyText(link);
    toast.success(t("copiedBookingLink"));
  }

  const dirty = dirtyManual || dirtyInvite.length > 0;
  const { confirmDiscard, discardDialogProps } = useUnsavedChangesGuard(open && dirty);

  function close() {
    setOpen(false);
    reset();
  }

  async function requestOpen(next: boolean) {
    if (next) return setOpen(true);
    if (!(await confirmDiscard())) return;
    // An untouched dialog keeps nothing worth clearing.
    if (dirty) close();
    else {
      setOpen(false);
      setTab("manual");
      setVisited([]);
    }
  }

  const edit = <T,>(set: (value: T) => void) => (value: T) => {
    setDirtyManual(true);
    set(value);
  };

  function reset() {
    setTab("manual");
    setVisited([]);
    setDirtyInvite([]);
    setDirtyManual(false);
    setType("screening");
    setMode("video");
    setDate("");
    setTime("");
    setDurationMins("45");
    setInterviewerId("");
    setPanelIds([]);
    setTitle("");
    setLocation("");
    setProvider("auto");
    setNotes("");
    setCandidateMessage("");
    setSendEmail(hasCandidateEmail);
  }

  function submit() {
    if (!hasApplication) {
      toast.error(t("noApplication"));
      return;
    }
    if (!applicationId) {
      toast.error(t("pickRole"));
      return;
    }
    if (!date || !time) {
      toast.error(t("pickDateTime"));
      return;
    }
    startTransition(async () => {
      const timeZone = getBrowserTimeZone();
      const result = await scheduleInterview({
        workspaceId,
        candidateId,
        applicationId,
        type,
        mode,
        scheduledAt: `${date}T${time}`,
        timeZone,
        durationMins: Number(durationMins),
        interviewerId: interviewerId || null,
        panelIds: panelIds.filter(Boolean),
        title: title.trim() || null,
        location: location.trim() || null,
        meetingProvider: mode === "video" ? provider : "auto",
        notes: notes.trim() || null,
        candidateMessage: candidateMessage.trim() || null,
        sendEmail: sendEmail && hasCandidateEmail,
        ...(prefill ? { invitationId: prefill.invitationId } : {}),
      });
      if (!result.success) {
        // The invitation may have been booked or revoked meanwhile.
        if (prefill) announceInvitationChange();
        toast.error(result.error ?? t("scheduleError"));
        return;
      }
      if (result.warning) toast.warning(result.warning);
      const emailNote = unshownEmailWarning(result);
      if (emailNote) toast.warning(emailNote);
      toast.success(t("scheduled"));
      if (prefill) announceInvitationChange();
      close();
      router.refresh();
      onScheduled?.();
    });
  }

  const invitable = applications.map(({ applicationId: id, jobTitle }) => ({ applicationId: id, jobTitle }));
  invitable.sort((a, b) => Number(b.applicationId === applicationId) - Number(a.applicationId === applicationId));

  return (
    <>
    <Dialog open={open} onOpenChange={requestOpen}>
      {trigger ? <DialogTrigger asChild>{trigger}</DialogTrigger> : null}
      <DialogContent size="lg" showCloseButton={!isPending}>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        <SubjectRow
          name={candidateName}
          avatarUrl={candidateAvatarUrl}
          jobTitle={selectedApplication?.jobTitle}
          stageName={selectedApplication?.currentStageName}
        />

        {!hasApplication ? (
          <p className="rounded-[var(--radius-inner)] bg-card-inset p-6 text-center text-body text-soft-ink">
            {t("noApplicationsDescription")}
          </p>
        ) : (
          <Tabs
            value={tab}
            onValueChange={(value) => {
              const next = value as TabKey;
              setTab(next);
              setVisited((seen) => (seen.includes(next) ? seen : [...seen, next]));
            }}
            className="min-w-0 gap-4"
          >
            {prefill ? (
              <Callout>{td("onBehalf")}</Callout>
            ) : (
              <TabsList aria-label={td("tabsLabel")} className="grid !h-auto w-full grid-cols-1 sm:grid-cols-3">
                {TABS.map((key) => (
                  <TabsTrigger key={key} value={key} className="h-auto min-h-10 min-w-0 whitespace-normal py-1.5 leading-tight hyphens-auto">
                    {td(`tabs.${key}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            )}
            {(["choose", "offer"] as const).map((key) =>
              visited.includes(key) ? (
                <TabsContent key={key} value={key} forceMount className="min-w-0 data-[state=inactive]:hidden">
                  <p className="mb-3 text-sm text-soft-ink">{td(`hint.${key}`)}</p>
                  <InviteForm
                    applications={invitable}
                    offer={key === "offer"}
                    onDirtyChange={(value) =>
                      setDirtyInvite((tabs) =>
                        value ? (tabs.includes(key) ? tabs : [...tabs, key]) : tabs.filter((t2) => t2 !== key),
                      )
                    }
                    onDone={() => {
                      close();
                      router.refresh();
                      onScheduled?.();
                    }}
                  />
                </TabsContent>
              ) : null,
            )}
            <TabsContent value="manual" forceMount className="min-w-0 space-y-5 data-[state=inactive]:hidden">
            {calLinkAvailable ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-inner)] bg-card-inset px-3.5 py-3">
                <div className="min-w-0 flex-1 basis-56 space-y-0.5">
                  <p className="text-body font-medium text-near-ink">{t("selfSchedule")}</p>
                  <p className="text-caption text-soft-ink">{t("selfScheduleDescription")}</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="bg-card"
                  onClick={copyBookingLink}
                >
                  <Link2 className="size-4" />
                  {t("copyBookingLink")}
                </Button>
              </div>
            ) : null}

            {applications.length > 1 ? (
              <Field label={t("role")}>
                <Select value={applicationId} onValueChange={edit(setApplicationId)}>
                  <SelectTrigger aria-label={t("role")} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {applications.map((application) => (
                      <SelectItem
                        key={application.applicationId}
                        value={application.applicationId}
                      >
                        {application.jobTitle}
                        {application.currentStageName
                          ? ` · ${application.currentStageName}`
                          : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}

            <Field label={t("type")}>
              <SegmentedControl
                aria-label={t("typeAriaLabel")}
                // Five long names do not fit a phone in one row.
                className="max-sm:!grid-cols-2"
                options={TYPES.map((option) => ({
                  value: option.key,
                  label: t(`types.${option.labelKey}`),
                }))}
                value={type}
                onValueChange={edit(setType)}
              />
            </Field>

            <FormSection title={t("sectionWhen")}>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)]">
                <Field label={t("date")} htmlFor="schedule-date">
                  <DatePicker
                    id="schedule-date"
                    value={date}
                    onChange={edit(setDate)}
                  />
                </Field>
                <Field label={t("time")} htmlFor="schedule-time">
                  <TimeSelect
                    id="schedule-time"
                    value={time}
                    onChange={edit(setTime)}
                  />
                </Field>
                <Field label={t("duration")} htmlFor="schedule-duration">
                  <Select
                    value={durationMins}
                    onValueChange={edit(setDurationMins)}
                  >
                    <SelectTrigger id="schedule-duration" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[...new Set([...DURATIONS, Number(durationMins)])].sort((a, b) => a - b).map((minutes) => (
                        <SelectItem key={minutes} value={String(minutes)}>
                          {t("minutes", { count: minutes })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              {warning ? <Callout tone="warning">{warning}</Callout> : null}
              <div role="status">
                {availability.status === "checking" ? (
                  <p className="text-caption text-soft-ink">{t("checkingAvailability")}</p>
                ) : null}
              </div>
            </FormSection>

            <FormSection title={t("sectionPeople")}>
              <InterviewerSelect
                label={t("interviewer")}
                value={interviewerId}
                onChange={edit(setInterviewerId)}
                members={memberOptions}
              />
              <PanelSelect
                members={memberOptions}
                leadId={interviewerId}
                value={panelIds}
                onChange={edit(setPanelIds)}
              />
              {open && tab === "manual" ? (
                <FreeTimes
                  applicationId={applicationId}
                  userIds={[interviewerId, ...panelIds]}
                  durationMins={Number(durationMins)}
                  date={date}
                  time={time}
                  onPick={(pickedDate, pickedTime) => {
                    edit(setDate)(pickedDate);
                    setTime(pickedTime);
                  }}
                />
              ) : null}
            </FormSection>

            <FormSection title={t("sectionWhere")}>
              <Field label={t("mode")}>
                <SegmentedControl
                  aria-label={t("modeAriaLabel")}
                  options={MODES.map((m) => ({
                    value: m.key,
                    label: t(`modes.${m.labelKey}`),
                    icon: m.icon,
                  }))}
                  value={mode}
                  onValueChange={edit(setMode)}
                />
              </Field>
              <div
                className={
                  mode === "video" ? "grid gap-3 sm:grid-cols-2" : "grid gap-3"
                }
              >
                {mode === "video" ? (
                  <Field label={t("provider")} htmlFor="schedule-provider">
                    <Select
                      value={provider}
                      onValueChange={(v) => edit(setProvider)(v as ProviderKey)}
                    >
                      <SelectTrigger id="schedule-provider" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PROVIDERS.map((key) => (
                          <SelectItem key={key} value={key}>
                            {t(`providers.${key}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                ) : null}
                <Field label={locationLabel} htmlFor="schedule-location">
                  <Input
                    id="schedule-location"
                    value={location}
                    onChange={(e) => edit(setLocation)(e.target.value)}
                    placeholder={
                      mode === "onsite"
                        ? t("officeAddressPlaceholder")
                        : "https://meet.google.com/…"
                    }
                  />
                </Field>
              </div>
              <Field label={t("titleOptional")} htmlFor="schedule-title">
                <Input
                  id="schedule-title"
                  value={title}
                  onChange={(e) => edit(setTitle)(e.target.value)}
                  placeholder={t("titlePlaceholder")}
                />
              </Field>
            </FormSection>

            <FormSection title={t("sectionMessages")}>
              <Field label={t("candidateMessage")} htmlFor="schedule-candidate-message">
                <Textarea
                  id="schedule-candidate-message"
                  value={candidateMessage}
                  onChange={(e) => edit(setCandidateMessage)(e.target.value)}
                  placeholder={t("candidateMessagePlaceholder")}
                  className="min-h-16"
                />
                <p className="text-caption text-soft-ink">{t("candidateMessageHint")}</p>
              </Field>
              <Field label={t("notes")} htmlFor="schedule-notes">
                <Textarea
                  id="schedule-notes"
                  value={notes}
                  onChange={(e) => edit(setNotes)(e.target.value)}
                  placeholder={t("notesPlaceholder")}
                  className="min-h-16"
                />
                <p className="text-caption text-soft-ink">{t("notesHint")}</p>
              </Field>
              <label className="flex items-start gap-3 rounded-[var(--radius-inner)] bg-card-inset px-3.5 py-3">
                <Checkbox
                  checked={sendEmail}
                  onCheckedChange={(checked) => edit(setSendEmail)(checked === true)}
                  disabled={!hasCandidateEmail}
                  className="mt-0.5"
                />
                <span className="space-y-0.5">
                  <span className="block text-body font-medium text-near-ink">
                    {t("sendInvite")}
                  </span>
                  <span className="block text-caption text-soft-ink">
                    {hasCandidateEmail ? t("inviteHint") : t("inviteNoEmail")}
                  </span>
                </span>
              </label>
            </FormSection>
            </TabsContent>
          </Tabs>
        )}

        {tab === "manual" ? (
        <DialogFooter className="sticky -bottom-6 -mx-6 -mb-6 border-t border-hairline bg-pure-snow px-6 py-4">
          <Button variant="outline" disabled={isPending} onClick={() => requestOpen(false)}>
            {t("cancel")}
          </Button>
          <Button onClick={submit} disabled={isPending || !hasApplication}>
            {isPending
              ? t("scheduling")
              : sendEmail && hasCandidateEmail
                ? t("scheduleAndSend")
                : t("schedule")}
          </Button>
        </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
    <UnsavedChangesDialog {...discardDialogProps} />
    </>
  );
}

/** A titled group of fields inside the dialog (when, who, where, messages). */
function FormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 border-t border-hairline pt-5">
      <h3 className="text-title font-semibold text-near-ink">{title}</h3>
      {children}
    </section>
  );
}

function Field({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <label
        htmlFor={htmlFor}
        className="text-small font-medium text-near-ink"
      >
        {label}
      </label>
      {children}
    </div>
  );
}

