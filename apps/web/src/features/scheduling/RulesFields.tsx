"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { interviewModeTitle, interviewTypeTitle } from "@/features/interviews/shared";

import { SLOT_STEP_MINS, type BookingRules } from "./rules";

/**
 * The booking rules as a form: shared by the invitation and the interview type
 * editor, so both ask the same things in the same words.
 */

export type RulesForm = {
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
  stepMins: BookingRules["stepMins"];
  provider: BookingRules["provider"];
  publicName: string;
  location: string;
  message: string;
  showNames: boolean;
  canReschedule: boolean;
  maxReschedules: number;
  cutoffHours: number;
  canCancel: boolean;
};

export const EMPTY_RULES: RulesForm = {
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
  stepMins: 30,
  provider: "auto",
  publicName: "",
  location: "",
  message: "",
  showNames: true,
  canReschedule: true,
  maxReschedules: 2,
  cutoffHours: 12,
  canCancel: true,
};

export function formOf(rules: BookingRules): RulesForm {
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
    stepMins: rules.stepMins,
    provider: rules.provider,
    publicName: rules.publicName ?? "",
    location: rules.location ?? "",
    message: rules.candidateMessage ?? "",
    showNames: rules.showInterviewerNames,
    canReschedule: rules.candidateCanReschedule,
    maxReschedules: rules.maxReschedules,
    cutoffHours: Math.round(rules.changeCutoffMins / 60),
    canCancel: rules.candidateCanCancel,
  };
}

/** `base` keeps what the form does not edit: observers, reminders, outage policy. */
export function rulesOf(form: RulesForm, base?: BookingRules) {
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
    stepMins: form.stepMins,
    provider: form.provider,
    publicName: form.publicName.trim() || null,
    location: form.location.trim() || null,
    candidateMessage: form.message.trim() || null,
    showInterviewerNames: form.showNames,
    candidateCanReschedule: form.canReschedule,
    maxReschedules: form.maxReschedules,
    changeCutoffMins: form.cutoffHours * 60,
    candidateCanCancel: form.canCancel,
    groups,
  };
}

export const selectClass =
  "h-10 w-full min-w-0 rounded-[var(--radius-btn)] border border-hairline bg-card px-3 text-sm text-near-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block min-w-0 space-y-1.5 text-sm font-medium text-near-ink">
      <span className="block [overflow-wrap:anywhere] hyphens-auto">{label}</span>
      {children}
    </label>
  );
}

function Tick({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <label className="flex min-h-9 items-center gap-2 text-sm text-near-ink">
      <Checkbox checked={checked} onCheckedChange={(value) => onChange(value === true)} />
      <span className="min-w-0 [overflow-wrap:anywhere] hyphens-auto">{label}</span>
    </label>
  );
}

type NumberKey =
  | "durationMins"
  | "horizonDays"
  | "noticeHours"
  | "bufferBeforeMins"
  | "bufferAfterMins"
  | "expiryDays"
  | "maxReschedules"
  | "cutoffHours";

const PROVIDERS = ["auto", "google_meet", "zoom", "teams", "jitsi", "external"] as const;

export function RulesFields({
  form,
  update,
  members,
  candidateChanges = false,
}: {
  form: RulesForm;
  update: (change: Partial<RulesForm>) => void;
  members: readonly { userId: string; name: string }[];
  /** The type editor also sets what the candidate may change afterwards. */
  candidateChanges?: boolean;
}) {
  const t = useTranslations("features.scheduling.invitations");
  const types = useTranslations("features.scheduling.types");
  const providers = useTranslations("features.candidates.scheduleDialog.providers");
  const labels = useTranslations("labels.interviews");

  const people = (key: "everyone" | "oneOf", other: "everyone" | "oneOf") => (
    <fieldset className="min-w-0 space-y-1.5">
      <legend className="mb-1.5 text-sm font-medium text-near-ink">{t(key)}</legend>
      <div className="max-h-40 space-y-1 overflow-y-auto rounded-[var(--radius-inner)] bg-card-inset p-2">
        {members.map((member) => (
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

  const number = (key: NumberKey, min: number, max: number) => (
    <Labelled label={key === "maxReschedules" || key === "cutoffHours" ? types(key) : t(`fields.${key}`)}>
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

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Labelled label={t("fields.type")}>
          <select className={selectClass} value={form.type} onChange={(event) => update({ type: event.target.value as RulesForm["type"] })}>
            {(["screening", "culture_fit", "technical", "onsite", "final"] as const).map((type) => (
              <option key={type} value={type}>{interviewTypeTitle(labels, type)}</option>
            ))}
          </select>
        </Labelled>
        <Labelled label={t("fields.mode")}>
          <select className={selectClass} value={form.mode} onChange={(event) => update({ mode: event.target.value as RulesForm["mode"] })}>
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

      <div className="grid gap-3 sm:grid-cols-2">
        <Labelled label={types("stepMins")}>
          <select className={selectClass} value={form.stepMins} onChange={(event) => update({ stepMins: Number(event.target.value) as RulesForm["stepMins"] })}>
            {SLOT_STEP_MINS.map((step) => (
              <option key={step} value={step}>{types("minutes", { count: step })}</option>
            ))}
          </select>
        </Labelled>
        {form.mode === "video" ? (
          <Labelled label={types("provider")}>
            <select className={selectClass} value={form.provider} onChange={(event) => update({ provider: event.target.value as RulesForm["provider"] })}>
              {PROVIDERS.map((key) => (
                <option key={key} value={key}>{providers(key)}</option>
              ))}
            </select>
          </Labelled>
        ) : null}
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
      <Tick label={t("fields.showNames")} checked={form.showNames} onChange={(showNames) => update({ showNames })} />

      {candidateChanges ? (
        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-1.5 text-sm font-medium text-near-ink">{types("candidateChanges")}</legend>
          <Tick label={types("canReschedule")} checked={form.canReschedule} onChange={(canReschedule) => update({ canReschedule })} />
          <Tick label={types("canCancel")} checked={form.canCancel} onChange={(canCancel) => update({ canCancel })} />
          <div className="grid gap-3 sm:grid-cols-2">
            {form.canReschedule ? number("maxReschedules", 0, 10) : null}
            {form.canReschedule || form.canCancel ? number("cutoffHours", 0, 336) : null}
          </div>
        </fieldset>
      ) : null}
    </>
  );
}
