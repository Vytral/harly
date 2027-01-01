"use client";

import Link from "next/link";
import type { Route } from "next";
import { useId, useState, type ReactNode } from "react";
import { MailIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { Callout } from "@/components/ui/callout";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { FormSection } from "@/components/ui/form-section";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useSafeAction } from "@/components/ui/use-safe-action";
import { toast } from "@/lib/notification-island/toast";

import { CandidateEmailPreview } from "./CandidateEmailPreview";
import { saveCandidateEmailSettingsAction } from "./email-rules-actions";
import {
  DEFAULT_DELAY_MINUTES,
  DELAY_CHOICES,
  SENDER_NAME_MAX,
  STAGE_EMAIL_SETTINGS,
  type CandidateEmailChanges,
  type CandidateEmailSettings,
  type StageEmailOverrides,
} from "./email-rules-shared";
import {
  isRuleInEffect,
  neverSendsAbove,
  type StageEmailMode,
  type StageEmailSetting,
} from "./policy";

const MEANINGS = ["single", "bulk", "automations", "api"] as const;

type Draft = {
  mode: StageEmailMode;
  delay: number;
  senderMode: "member" | "workspace";
  senderName: string;
  receivedEmail: boolean;
};

const draftOf = (settings: CandidateEmailSettings): Draft => ({
  mode: settings.policy ?? "legacy",
  delay: settings.delayMinutes ?? DEFAULT_DELAY_MINUTES,
  senderMode: settings.senderMode ?? "member",
  senderName: settings.senderName ?? "",
  receivedEmail: settings.receivedEmail !== false,
});

/** Only what differs from what was loaded, so nothing else is ever written. */
function changesBetween(base: CandidateEmailSettings, draft: Draft): CandidateEmailChanges {
  const before = draftOf(base);
  const changes: CandidateEmailChanges = {};
  if (draft.mode !== "legacy" && draft.mode !== before.mode) {
    changes.policy = { from: base.policy, to: draft.mode };
  }
  if (draft.mode === "automatic" && draft.delay !== before.delay) {
    changes.delayMinutes = { from: base.delayMinutes, to: draft.delay };
  }
  if (draft.receivedEmail !== before.receivedEmail) {
    changes.receivedEmail = { from: base.receivedEmail, to: draft.receivedEmail };
  }
  if (draft.senderMode !== before.senderMode) {
    changes.senderMode = { from: base.senderMode, to: draft.senderMode };
  }
  if (draft.senderMode === "workspace" && draft.senderName.trim() !== before.senderName) {
    changes.senderName = { from: base.senderName, to: draft.senderName.trim() || null };
  }
  return changes;
}

function Choice({
  name,
  value,
  checked,
  onSelect,
  title,
  description,
}: {
  name: string;
  value: string;
  checked: boolean;
  onSelect: () => void;
  title: string;
  description: string;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-start gap-3 rounded-[var(--radius-inner)] bg-card-inset px-3 py-2.5 has-[:checked]:bg-lime-wash has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
    >
      <input
        id={id}
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onSelect}
        aria-describedby={`${id}-description`}
        aria-labelledby={`${id}-title`}
        className="mt-1 size-4 shrink-0 accent-[var(--near-ink)]"
      />
      <span className="min-w-0 break-words">
        <span id={`${id}-title`} className="block text-sm font-medium text-near-ink">
          {title}
        </span>
        <span id={`${id}-description`} className="block text-small text-soft-ink">
          {description}
        </span>
      </span>
    </label>
  );
}

/** A stored rule that a level above, which never sends, keeps without effect. */
function NotInEffect({
  rule,
  above,
}: {
  rule: StageEmailSetting;
  above: "workspace" | "job" | null;
}) {
  const t = useTranslations("features.comms.candidateEmails.overrides");
  if (!above || isRuleInEffect(rule, above)) return null;
  return <span className="block text-muted-foreground">{t(`notInEffect.${above}`)}</span>;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2 border-t border-hairline pt-4">
      <h3 className="text-sm font-semibold text-near-ink">{title}</h3>
      {children}
    </div>
  );
}

/** Settings > Email: the workspace's rule for stage update emails, and who they are from. */
export function CandidateEmailsCard({
  initial,
  overrides,
  holdMinutes,
  emailReady,
  statusHidden,
}: {
  initial: CandidateEmailSettings;
  overrides: StageEmailOverrides;
  /** The wait of a rejection made in a review session. */
  holdMinutes: number;
  emailReady: boolean;
  /** The workspace hides application status, so stage updates are never sent. */
  statusHidden: boolean;
}) {
  const t = useTranslations("features.comms.candidateEmails");
  const rules = useTranslations("features.comms.rules");
  const confirm = useConfirm();
  const delayId = useId();
  const nameId = useId();
  const [base, setBase] = useState(initial);
  const [draft, setDraft] = useState(() => draftOf(initial));
  const [error, setError] = useState<string>();
  const changes = changesBetween(base, draft);
  const dirty = Object.keys(changes).length > 0;
  const edit = (patch: Partial<Draft>) => {
    setError(undefined);
    setDraft((current) => ({ ...current, ...patch }));
  };

  const [, save, saving, failure] = useSafeAction(async (_: null, input: CandidateEmailChanges) => {
    const result = await saveCandidateEmailSettingsAction(input);
    if (result.ok) {
      setBase(result.settings);
      setDraft(draftOf(result.settings));
      toast.success(t("saved"));
    } else if (result.error === "conflict") {
      setBase(result.settings);
      setDraft(draftOf(result.settings));
      setError(t("conflict"));
    } else {
      setError(t("invalid"));
    }
    return null;
  }, null);

  async function submit() {
    // Leaving "as before" is a one-way door, so say what stops.
    const target = changes.policy?.to;
    if (
      target &&
      base.policy === null &&
      !(await confirm({
        tone: "warning",
        title: t("leaveLegacy.title", { rule: rules(target) }),
        description: t(`leaveLegacy.${target}`),
        confirmLabel: t("leaveLegacy.confirm"),
        reversible: false,
      }))
    ) {
      return;
    }
    save(changes);
  }

  const delays = [...new Set<number>([...DELAY_CHOICES, draftOf(base).delay])].sort((a, b) => a - b);
  const modes: StageEmailMode[] = base.policy === null ? ["legacy", ...STAGE_EMAIL_SETTINGS] : [...STAGE_EMAIL_SETTINGS];

  return (
    <FormSection
      id="candidate-emails"
      icon={MailIcon}
      title={t("title")}
      description={t("description")}
      dirty={dirty}
      saving={saving}
      action={() => void submit()}
      onDiscard={() => {
        setError(undefined);
        setDraft(draftOf(base));
      }}
      error={error ?? failure?.message}
    >
      {emailReady ? null : <Callout tone="warning">{t("noProvider")}</Callout>}
      {statusHidden ? <Callout tone="warning">{t("statusHidden")}</Callout> : null}

      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-semibold text-near-ink">{t("ruleLegend")}</legend>
        {modes.map((mode) => (
          <Choice
            key={mode}
            name="stageEmailPolicy"
            value={mode}
            checked={draft.mode === mode}
            onSelect={() => edit({ mode })}
            title={rules(mode)}
            description={t(`summary.${mode}`)}
          />
        ))}
      </fieldset>
      {base.policy === null ? <p className="text-small text-soft-ink">{t("legacyNotice")}</p> : null}

      {draft.mode === "automatic" ? (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={delayId} className="text-sm text-near-ink">
            {t("delayLabel")}
          </label>
          <select
            id={delayId}
            value={draft.delay}
            onChange={(event) => edit({ delay: Number(event.target.value) })}
            className="h-9 max-w-full rounded-[var(--radius-btn)] border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {delays.map((minutes) => (
              <option key={minutes} value={minutes}>
                {t("delayOption", { minutes })}
              </option>
            ))}
          </select>
          <p className="basis-full text-small text-soft-ink">{t("delayHelp")}</p>
        </div>
      ) : null}

      <div className="space-y-2" aria-live="polite">
        <h3 className="text-sm font-semibold text-near-ink">{t("meaningTitle", { rule: rules(draft.mode) })}</h3>
        <dl className="space-y-2 text-small">
          {MEANINGS.map((key) => (
            <div key={key}>
              <dt className="font-medium text-near-ink">{t(`meaning.${key}`)}</dt>
              <dd className="text-soft-ink">{t(`${draft.mode}.${key}`)}</dd>
            </div>
          ))}
        </dl>
        <ul className="list-disc space-y-1 pl-4 text-small text-soft-ink">
          {(["forwardOnly", "offer", "stageSwitch", "reopen", "assistant", "sendStep", "scheduled"] as const).map((key) => (
            <li key={key}>{t(`always.${key}`)}</li>
          ))}
        </ul>
      </div>

      {draft.mode === "never" ? (
        <Group title={t("notCovered.title")}>
          <ul className="list-disc space-y-1 pl-4 text-small text-soft-ink">
            {(["rejections", "written", "transactional", "workflows"] as const).map((key) => (
              <li key={key}>{t(`notCovered.${key}`)}</li>
            ))}
          </ul>
        </Group>
      ) : null}

      <Group title={t("rejections.title")}>
        <p className="text-small text-soft-ink">{t("rejections.separate")}</p>
        <p className="text-small text-soft-ink">{t("rejections.defaults")}</p>
        <p className="text-small text-soft-ink">{t("rejections.hold")}</p>
        <p className="text-small text-soft-ink">{t("rejections.review", { minutes: holdMinutes })}</p>
        <p className="text-small text-soft-ink">{t("rejections.notHeld")}</p>
        <Link href={"/settings/hiring" as Route} className="text-small font-medium text-near-ink underline">
          {t("rejections.reviewLink")}
        </Link>
      </Group>

      <Group title={t("overrides.title")}>
        <p className="text-small text-soft-ink">
          {t("overrides.summary", { stages: overrides.stageCount, jobs: overrides.jobCount })}
        </p>
        <p className="text-small text-soft-ink">{t("overrides.precedence")}</p>
        {overrides.jobs.length > 0 ? (
          <ul className="max-h-56 space-y-2 overflow-y-auto text-small">
            {overrides.jobs.map((job) => (
              <li key={job.id} className="break-words">
                <Link href={`/dashboard/jobs/${job.id}/edit` as Route} className="font-medium text-near-ink underline">
                  {job.title}
                </Link>
                <ul className="text-soft-ink">
                  {job.rule ? (
                    <li>
                      {t("overrides.job", { rule: rules(job.rule) })}
                      <NotInEffect rule={job.rule} above={neverSendsAbove("job", { workspace: base.policy })} />
                    </li>
                  ) : null}
                  {job.stages.map((stage) => (
                    <li key={stage.id}>
                      {t("overrides.stage", { stage: stage.name, rule: rules(stage.rule) })}
                      <NotInEffect
                        rule={stage.rule}
                        above={neverSendsAbove("stage", { workspace: base.policy, job: job.rule })}
                      />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ) : null}
      </Group>

      <Group title={t("received.title")}>
        <label className="flex min-h-11 items-center gap-3 text-sm text-near-ink sm:min-h-9">
          <Switch
            checked={draft.receivedEmail}
            onCheckedChange={(receivedEmail) => edit({ receivedEmail })}
          />
          {t("received.title")}
        </label>
        <p className="text-small text-soft-ink">{t("received.help")}</p>
        <p className="text-small text-soft-ink">{t("received.repeat")}</p>
      </Group>

      <Group title={t("sender.title")}>
        <p className="text-small text-soft-ink">{t("sender.description")}</p>
        <fieldset className="space-y-2">
          <legend className="sr-only">{t("sender.title")}</legend>
          {(["member", "workspace"] as const).map((mode) => (
            <Choice
              key={mode}
              name="candidateSenderMode"
              value={mode}
              checked={draft.senderMode === mode}
              onSelect={() => edit({ senderMode: mode })}
              title={t(`sender.${mode}`)}
              description={t(`sender.${mode}Help`)}
            />
          ))}
        </fieldset>
        {draft.senderMode === "workspace" ? (
          <div className="space-y-1">
            <label htmlFor={nameId} className="text-sm text-near-ink">
              {t("sender.nameLabel")}
            </label>
            <Input
              id={nameId}
              value={draft.senderName}
              maxLength={SENDER_NAME_MAX}
              placeholder={t("sender.namePlaceholder")}
              aria-describedby={`${nameId}-help`}
              onChange={(event) => edit({ senderName: event.target.value })}
              className="max-w-sm"
            />
            <p id={`${nameId}-help`} className="text-small text-soft-ink">
              {t("sender.nameHelp")}
            </p>
          </div>
        ) : null}
      </Group>

      <Group title={t("preview.title")}>
        <CandidateEmailPreview
          senderMode={draft.senderMode}
          senderName={draft.senderName}
          sent={!statusHidden && draft.mode !== "never"}
        />
      </Group>
    </FormSection>
  );
}
