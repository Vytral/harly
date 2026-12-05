"use client";

import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Link2, MapPin, Phone, Video } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "@/lib/notification-island/toast";
import { copyText } from "@/lib/utils";

import { scheduleInterview } from "@/features/interviews/actions";
import { unshownEmailWarning } from "@/lib/email/delivery-warning";

import { checkAvailability } from "@/lib/gcal/availability";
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
  NonexistentLocalTimeError,
  parseScheduledAt,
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
}: {
  candidateId: string;
  workspaceId: string;
  candidateName: string;
  candidateEmail: string;
  candidateAvatarUrl?: string | null;
  applications: ScheduleApplicationOption[];
  members: ScheduleMemberOption[];
  cal: ScheduleCalConfig;
  trigger: ReactNode;
}) {
  const t = useTranslations("features.candidates.scheduleDialog");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // A rejected, hired or withdrawn application has no interview left to hold.
  const applications = useMemo(
    () => allApplications.filter(isSchedulable),
    [allApplications],
  );
  const [applicationId, setApplicationId] = useState(
    applications[0]?.applicationId ?? "",
  );
  const [type, setType] = useState<TypeKey>("screening");
  const [mode, setMode] = useState<ModeKey>("video");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [durationMins, setDurationMins] = useState("45");
  const [interviewerId, setInterviewerId] = useState("");
  const [panelIds, setPanelIds] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [provider, setProvider] = useState<ProviderKey>("auto");
  const [notes, setNotes] = useState("");
  const [candidateMessage, setCandidateMessage] = useState("");
  const [sendEmail, setSendEmail] = useState(Boolean(candidateEmail.trim()));
  const [isPending, startTransition] = useTransition();
  const [availabilityWarning, setAvailabilityWarning] = useState<string | null>(null);
  const [checkingAvailability, setCheckingAvailability] = useState(false);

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

  async function checkTimeAvailability(
    newDate: string,
    newTime: string,
    duration: string,
    interviewer?: string,
    panel: string[] = panelIds,
  ) {
    if (!newDate || !newTime) {
      setAvailabilityWarning(null);
      return;
    }
    setCheckingAvailability(true);
    try {
      const timeZone = getBrowserTimeZone();
      const start = parseScheduledAt(`${newDate}T${newTime}`, timeZone);
      const end = new Date(start.getTime() + Number(duration) * 60_000);
      const result = await checkAvailability({
        timeMin: start,
        timeMax: end,
        interviewerId: interviewer ?? (interviewerId || undefined),
        interviewerIds: panel.filter(Boolean),
        candidateId,
      });
      const calendarUnchecked = result.gcalAvailability === "unknown";
      const calendarCount = result.gcalBusy.length;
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
      setAvailabilityWarning(warning);
    } catch (error) {
      if (error instanceof NonexistentLocalTimeError) {
        setAvailabilityWarning(error.message);
        return;
      }
      // Silently fail , don't block scheduling on availability check.
    } finally {
      setCheckingAvailability(false);
    }
  }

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

  function reset() {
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
    setAvailabilityWarning(null);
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
      });
      if (!result.success) {
        toast.error(result.error ?? t("scheduleError"));
        return;
      }
      if (result.warning) toast.warning(result.warning);
      const emailNote = unshownEmailWarning(result);
      if (emailNote) toast.warning(emailNote);
      toast.success(t("scheduled"));
      setOpen(false);
      reset();
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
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
          <div className="space-y-5">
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
                <Select value={applicationId} onValueChange={setApplicationId}>
                  <SelectTrigger className="w-full">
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
                options={TYPES.map((option) => ({
                  value: option.key,
                  label: t(`types.${option.labelKey}`),
                }))}
                value={type}
                onValueChange={setType}
              />
            </Field>

            <FormSection title={t("sectionWhen")}>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)]">
                <Field label={t("date")} htmlFor="schedule-date">
                  <DatePicker
                    id="schedule-date"
                    value={date}
                    onChange={(value) => {
                      setDate(value);
                      checkTimeAvailability(value, time, durationMins);
                    }}
                  />
                </Field>
                <Field label={t("time")} htmlFor="schedule-time">
                  <TimeSelect
                    id="schedule-time"
                    value={time}
                    onChange={(value) => {
                      setTime(value);
                      checkTimeAvailability(date, value, durationMins);
                    }}
                  />
                </Field>
                <Field label={t("duration")} htmlFor="schedule-duration">
                  <Select
                    value={durationMins}
                    onValueChange={(value) => {
                      setDurationMins(value);
                      checkTimeAvailability(date, time, value);
                    }}
                  >
                    <SelectTrigger id="schedule-duration" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {DURATIONS.map((d) => (
                        <SelectItem key={d} value={String(d)}>
                          {t("minutes", { count: d })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              {availabilityWarning ? (
                <Callout tone="warning">{availabilityWarning}</Callout>
              ) : null}
              {checkingAvailability ? (
                <p className="text-caption text-soft-ink">{t("checkingAvailability")}</p>
              ) : null}
            </FormSection>

            <FormSection title={t("sectionPeople")}>
              <InterviewerSelect
                label={t("interviewer")}
                value={interviewerId}
                onChange={(value) => {
                  setInterviewerId(value);
                  if (date && time) {
                    checkTimeAvailability(date, time, durationMins, value);
                  }
                }}
                members={memberOptions}
              />
              <PanelSelect
                members={memberOptions}
                leadId={interviewerId}
                value={panelIds}
                onChange={(next) => {
                  setPanelIds(next);
                  if (date && time) {
                    checkTimeAvailability(date, time, durationMins, undefined, next);
                  }
                }}
              />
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
                  onValueChange={setMode}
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
                      onValueChange={(v) => setProvider(v as ProviderKey)}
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
                    onChange={(e) => setLocation(e.target.value)}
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
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("titlePlaceholder")}
                />
              </Field>
            </FormSection>

            <FormSection title={t("sectionMessages")}>
              <Field label={t("candidateMessage")} htmlFor="schedule-candidate-message">
                <Textarea
                  id="schedule-candidate-message"
                  value={candidateMessage}
                  onChange={(e) => setCandidateMessage(e.target.value)}
                  placeholder={t("candidateMessagePlaceholder")}
                  className="min-h-16"
                />
                <p className="text-caption text-soft-ink">{t("candidateMessageHint")}</p>
              </Field>
              <Field label={t("notes")} htmlFor="schedule-notes">
                <Textarea
                  id="schedule-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={t("notesPlaceholder")}
                  className="min-h-16"
                />
                <p className="text-caption text-soft-ink">{t("notesHint")}</p>
              </Field>
              <label className="flex items-start gap-3 rounded-[var(--radius-inner)] bg-card-inset px-3.5 py-3">
                <Checkbox
                  checked={sendEmail}
                  onCheckedChange={(checked) => setSendEmail(checked === true)}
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
          </div>
        )}

        <DialogFooter className="sticky -bottom-6 -mx-6 -mb-6 border-t border-hairline bg-pure-snow px-6 py-4">
          <Button variant="outline" disabled={isPending} onClick={() => setOpen(false)}>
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
      </DialogContent>
    </Dialog>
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

