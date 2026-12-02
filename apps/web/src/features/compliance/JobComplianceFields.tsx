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

import {
  NOTICE_KINDS,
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

/**
 * The job editor's switches for voluntary self-identification and the hiring
 * notices: follow the workspace (the default) or turn each on or off for this
 * job only. Posted as `applicationComplianceJson`.
 */
export function JobComplianceFields({
  initial,
  workspace,
}: {
  initial: JobComplianceOverrides | undefined;
  workspace: HiringComplianceSettings | null;
}) {
  const t = useTranslations("features.compliance.jobFields");
  const tTitles = useTranslations("features.compliance.notices.titles");
  const [selfId, setSelfId] = useState<Choice>(toChoice(initial?.selfIdentification));
  const [notices, setNotices] = useState<Record<NoticeKind, Choice>>(() =>
    Object.fromEntries(NOTICE_KINDS.map((kind) => [kind, toChoice(initial?.notices?.[kind])])) as Record<
      NoticeKind,
      Choice
    >,
  );

  const json = useMemo(() => {
    const overrides: JobComplianceOverrides = {};
    const selfIdentification = fromChoice(selfId);
    if (selfIdentification !== undefined) overrides.selfIdentification = selfIdentification;
    const noticeOverrides: Partial<Record<NoticeKind, boolean>> = {};
    for (const kind of NOTICE_KINDS) {
      const value = fromChoice(notices[kind]);
      if (value !== undefined) noticeOverrides[kind] = value;
    }
    if (Object.keys(noticeOverrides).length > 0) overrides.notices = noticeOverrides;
    return JSON.stringify(overrides);
  }, [selfId, notices]);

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
      <p className="text-xs text-muted-foreground">
        {t.rich("settingsLink", {
          link: (chunks) => (
            <Link href="/settings/hiring" className="font-medium text-near-ink underline underline-offset-2">
              {chunks}
            </Link>
          ),
        })}
      </p>
    </div>
  );
}
