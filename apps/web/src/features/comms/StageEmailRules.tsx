"use client";

import { createContext, useContext, useEffect, useId, useState } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { loadStageEmailRulesAction, saveJobStageEmailRuleAction } from "./email-rules-actions";
import { ruleInForce, STAGE_EMAIL_SETTINGS, type StageEmailRules } from "./email-rules-shared";
import { isRuleInEffect, neverSendsAbove, type StageEmailSetting } from "./policy";

/** What the stages of the open job inherit. Null until it is known. */
export const StageEmailRulesContext = createContext<StageEmailRules | null>(null);

export const useStageEmailRules = () => useContext(StageEmailRulesContext);

export function useJobStageEmailRules(jobId: string, open: boolean) {
  const [rules, setRules] = useState<StageEmailRules | null>(null);
  const [error, setError] = useState<"load" | "save" | "conflict" | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    let stale = false;
    loadStageEmailRulesAction(jobId).then(
      (loaded) => {
        if (stale) return;
        setRules(loaded);
        setError(null);
      },
      () => !stale && setError("load"),
    );
    return () => {
      stale = true;
    };
  }, [jobId, open]);

  async function save(to: StageEmailSetting | null) {
    if (!rules) return;
    setSaving(true);
    setError(null);
    try {
      const result = await saveJobStageEmailRuleAction({ jobId, from: rules.job, to });
      setRules((current) => ({ ...current, ...result.rules }));
      if (!result.ok) setError("conflict");
    } catch {
      setError("save");
    } finally {
      setSaving(false);
    }
  }

  return { rules, error, saving, save };
}

/** The select of one level: inherit, or a rule of its own. */
export function StageEmailRuleSelect({
  value,
  inherited,
  inheritLabel,
  disabled,
  describedBy,
  onChange,
  id,
  above,
}: {
  id: string;
  /** The level above that never sends: only "never" or inheriting can be chosen. */
  above: "workspace" | "job" | null;
  value: StageEmailSetting | null;
  inherited: string;
  inheritLabel: "inheritJob" | "inheritWorkspace";
  disabled: boolean;
  describedBy?: string;
  onChange: (value: StageEmailSetting | null) => void;
}) {
  const t = useTranslations("features.comms.stageRule");
  const rules = useTranslations("features.comms.rules");
  return (
    <select
      id={id}
      value={value ?? ""}
      disabled={disabled}
      aria-describedby={describedBy}
      onChange={(event) => onChange((event.target.value || null) as StageEmailSetting | null)}
      className="h-8 max-w-full min-w-0 rounded-[var(--radius-btn)] border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
    >
      <option value="">{t(inheritLabel, { rule: inherited })}</option>
      {STAGE_EMAIL_SETTINGS.filter(
        // A stored looser rule stays readable, but cannot be chosen.
        (mode) => isRuleInEffect(mode, above) || mode === value,
      ).map((mode) => (
        <option key={mode} value={mode} disabled={!isRuleInEffect(mode, above)}>
          {rules(mode)}
        </option>
      ))}
    </select>
  );
}

/** Why a level offers fewer rules, and what a stored looser one is worth. */
export function NeverAboveNote({
  above,
  value,
  canChangeWorkspace,
}: {
  above: "workspace" | "job" | null;
  value: StageEmailSetting | null;
  canChangeWorkspace?: boolean;
}) {
  const t = useTranslations("features.comms.stageRule");
  const rules = useTranslations("features.comms.rules");
  if (!above) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {value && !isRuleInEffect(value, above)
        ? t(`notInEffect.${above}`, { rule: rules(value) })
        : t(`limit.${above}`)}
      {above === "workspace" && canChangeWorkspace ? (
        <>
          {" "}
          <Link href={"/settings/email" as Route} className="font-medium text-near-ink underline">
            {t("workspaceLink")}
          </Link>
        </>
      ) : null}
    </p>
  );
}

/** The job's own rule, above its stages in the stage editor. */
export function JobStageEmailRule({ state }: { state: ReturnType<typeof useJobStageEmailRules> }) {
  const t = useTranslations("features.comms.stageRule");
  const rules = useTranslations("features.comms.rules");
  const id = useId();
  const { rules: loaded, error, saving, save } = state;
  if (!loaded) {
    return error ? (
      <p role="alert" className="text-xs text-destructive">
        {t("errors.load")}
      </p>
    ) : null;
  }
  const { mode, source } = ruleInForce(loaded);
  const above = neverSendsAbove("job", loaded);
  return (
    <div className="space-y-1.5 rounded-[var(--radius-inner)] bg-card-inset px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-xs font-medium text-near-ink">
          {t("jobLabel")}
        </label>
        <StageEmailRuleSelect
          id={id}
          value={loaded.job}
          inherited={rules(loaded.workspace ?? "legacy")}
          inheritLabel="inheritWorkspace"
          above={above}
          disabled={saving}
          describedBy={`${id}-effective`}
          onChange={(to) => void save(to)}
        />
      </div>
      <p id={`${id}-effective`} aria-live="polite" className="text-xs text-muted-foreground">
        {t("inForce", { rule: rules(mode), source: t(`source.${source}`) })}
      </p>
      <NeverAboveNote
        above={above}
        value={loaded.job}
        canChangeWorkspace={loaded.canChangeWorkspace}
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {t(`errors.${error}`)}
        </p>
      ) : null}
    </div>
  );
}
