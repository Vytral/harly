"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { CANADA_RULES, checkCanadianPosting, type CanadaPostingInput } from "./canada";
import {
  NOTICE_KINDS,
  resolveNotices,
  type HiringComplianceSettings,
  type JobComplianceOverrides,
  type NoticeKind,
} from "./config";

type Choice = "inherit" | "on" | "off";

function toChoice(value: boolean | undefined): Choice {
  return value === undefined ? "inherit" : value ? "on" : "off";
}

function fromChoice(choice: Choice): boolean | undefined {
  return choice === "inherit" ? undefined : choice === "on";
}

/** What the editor knows about the posting being written, for the Canadian posting checks. */
export type JobPostingDraft = Omit<CanadaPostingInput, "jobNotices" | "formNotices">;

/**
 * The job editor's switches for voluntary self-identification and the hiring
 * notices: follow the workspace (the default) or turn each on or off for this
 * job only. Posted as `applicationComplianceJson`.
 */
export function JobComplianceFields({
  initial,
  workspace,
  posting,
}: {
  initial: JobComplianceOverrides | undefined;
  workspace: HiringComplianceSettings | null;
  /** The posting as written so far. With it, jobs in Canada get non-blocking posting warnings. */
  posting?: JobPostingDraft;
}) {
  const t = useTranslations("features.compliance.jobFields");
  const tCanada = useTranslations("features.compliance.canada");
  const tTitles = useTranslations("features.compliance.notices.titles");
  const [selfId, setSelfId] = useState<Choice>(toChoice(initial?.selfIdentification));
  const [notices, setNotices] = useState<Record<NoticeKind, Choice>>(() =>
    Object.fromEntries(NOTICE_KINDS.map((kind) => [kind, toChoice(initial?.notices?.[kind])])) as Record<
      NoticeKind,
      Choice
    >,
  );

  const overrides = useMemo(() => {
    const overrides: JobComplianceOverrides = {};
    const selfIdentification = fromChoice(selfId);
    if (selfIdentification !== undefined) overrides.selfIdentification = selfIdentification;
    const noticeOverrides: Partial<Record<NoticeKind, boolean>> = {};
    for (const kind of NOTICE_KINDS) {
      const value = fromChoice(notices[kind]);
      if (value !== undefined) noticeOverrides[kind] = value;
    }
    if (Object.keys(noticeOverrides).length > 0) overrides.notices = noticeOverrides;
    return overrides;
  }, [selfId, notices]);
  const json = useMemo(() => JSON.stringify(overrides), [overrides]);

  // Warnings only: they never stop a save or a publish.
  const issues = useMemo(() => {
    if (!posting) return [];
    return checkCanadianPosting({
      ...posting,
      jobNotices: workspace ? resolveNotices(workspace, overrides, "job") : [],
      formNotices: workspace ? resolveNotices(workspace, overrides, "form") : [],
    });
  }, [posting, workspace, overrides]);

  function choiceSelect(
    id: string,
    value: Choice,
    onChange: (next: Choice) => void,
    workspaceDefault: boolean | null,
  ) {
    return (
      <Select value={value} onValueChange={(next) => onChange(next as Choice)}>
        <SelectTrigger id={id} className="h-9 w-full sm:w-64">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="inherit">
            {workspaceDefault === null
              ? t("inherit")
              : workspaceDefault
                ? t("inheritOn")
                : t("inheritOff")}
          </SelectItem>
          <SelectItem value="on">{t("on")}</SelectItem>
          <SelectItem value="off">{t("off")}</SelectItem>
        </SelectContent>
      </Select>
    );
  }

  const rows: Array<{ id: string; label: string; hint?: string; control: React.ReactNode }> = [
    {
      id: "job-self-id",
      label: t("selfId"),
      hint: t("selfIdHint"),
      control: choiceSelect("job-self-id", selfId, setSelfId, workspace?.selfIdentification.enabled ?? null),
    },
    ...NOTICE_KINDS.map((kind) => {
      const written = Boolean(workspace?.notices[kind].text.trim());
      return {
        id: `job-notice-${kind}`,
        label: tTitles(kind),
        hint: workspace && !written ? t("noticeNotWritten") : undefined,
        control: choiceSelect(
          `job-notice-${kind}`,
          notices[kind],
          (next) => setNotices((current) => ({ ...current, [kind]: next })),
          workspace ? workspace.notices[kind].enabled : null,
        ),
      };
    }),
  ];

  return (
    <div className="space-y-3">
      <input type="hidden" name="applicationComplianceJson" value={json} />
      <div className="divide-y divide-hairline rounded-lg border border-input bg-card">
        {rows.map((row) => (
          <div key={row.id} className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <Label htmlFor={row.id} className="text-sm font-medium">
                {row.label}
              </Label>
              {row.hint ? <p className="mt-0.5 text-xs text-muted-foreground">{row.hint}</p> : null}
            </div>
            {row.control}
          </div>
        ))}
      </div>
      {issues.length > 0 ? (
        <div
          role="status"
          className="space-y-2 rounded-lg border border-input bg-card-inset px-3.5 py-3 text-[13px] leading-relaxed"
        >
          <p className="font-medium text-near-ink">{tCanada("warningsTitle")}</p>
          <ul className="space-y-2">
            {issues.map((issue) => {
              const rule = CANADA_RULES[issue.rule];
              return (
                <li key={`${issue.code}-${issue.rule}`} className="text-soft-ink">
                  <span>
                    {tCanada(`issues.${issue.code}`, { province: tCanada(`jurisdictions.${issue.province}`) })}
                  </span>{" "}
                  <a
                    href={rule.url}
                    target="_blank"
                    rel="noreferrer"
                    className="whitespace-nowrap text-xs underline underline-offset-2"
                  >
                    {rule.citation}
                  </a>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted-foreground">{tCanada("warningsNote")}</p>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {t.rich("settingsLink", {
          link: (chunks) => (
            <Link href="/settings/legal#hiring-notices" className="font-medium text-near-ink underline underline-offset-2">
              {chunks}
            </Link>
          ),
        })}
      </p>
    </div>
  );
}
