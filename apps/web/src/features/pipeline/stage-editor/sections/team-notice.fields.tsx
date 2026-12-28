"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import type { StageTeamNotice } from "@harly/db";

import { TEAM_NOTICE_ROLES, normaliseTeamNotice } from "@/features/comms/team-notice";
import {
  loadTeamNoticeOptionsAction,
  type TeamNoticeOptions,
} from "@/features/comms/team-notice-actions";

import type { StageSection, StageSectionProps } from "./fields-types";
import { teamNoticeSetting } from "./team-notice";

const row = "flex min-h-11 items-center gap-2 text-xs text-near-ink sm:min-h-7";
const box = "size-4 shrink-0 accent-[var(--color-near-ink)]";

function TeamNoticeFields({ jobId, stage, busy, onSave }: StageSectionProps) {
  const t = useTranslations("features.comms.teamNotice");
  const [options, setOptions] = useState<TeamNoticeOptions | null>(null);
  const [failed, setFailed] = useState(false);
  const notice = stage.teamNotice ?? {};
  const chosen =
    Number(Boolean(notice.owner)) +
    Number(Boolean(notice.team)) +
    (notice.roles?.length ?? 0) +
    (notice.userIds?.length ?? 0);

  function load() {
    if (options) return;
    setFailed(false);
    loadTeamNoticeOptionsAction(jobId).then(setOptions, () => setFailed(true));
  }
  const save = (change: Partial<StageTeamNotice>) =>
    onSave({
      teamNotice: {
        from: stage.teamNotice,
        to: normaliseTeamNotice({ ...notice, ...change }),
      },
    });
  const toggle = <T extends string>(list: readonly T[] | undefined, value: T, on: boolean) =>
    on ? [...(list ?? []), value] : (list ?? []).filter((item) => item !== value);

  return (
    <details
      className="mt-2 pl-[4.5rem] max-sm:pl-0"
      onToggle={(event) => {
        if (event.currentTarget.open) load();
      }}
    >
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 rounded-sm text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7">
        {t("summary", { count: chosen })}
        <span className="sr-only"> ({stage.name})</span>
      </summary>
      <fieldset disabled={busy} className="space-y-2 pt-1">
        <legend className="sr-only">
          {t("legend")} ({stage.name})
        </legend>
        <p className="text-xs text-muted-foreground">{t("internal")}</p>
        <p className="text-xs text-muted-foreground">{t("neverSend")}</p>
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:gap-x-4">
          <label className={row}>
            <input
              type="checkbox"
              className={box}
              checked={Boolean(notice.owner)}
              onChange={(event) => save({ owner: event.target.checked })}
            />
            {t("owner")}
          </label>
          <label className={row}>
            <input
              type="checkbox"
              className={box}
              checked={Boolean(notice.team)}
              onChange={(event) => save({ team: event.target.checked })}
            />
            {t("team")}
          </label>
          {TEAM_NOTICE_ROLES.map((role) => (
            <label key={role} className={row}>
              <input
                type="checkbox"
                className={box}
                checked={Boolean(notice.roles?.includes(role))}
                onChange={(event) =>
                  save({ roles: toggle(notice.roles, role, event.target.checked) })
                }
              />
              {t(`roles.${role}`)}
            </label>
          ))}
        </div>
        {options ? (
          <div role="group" aria-label={t("members")}>
            <p className="text-xs font-medium text-near-ink">{t("members")}</p>
            <div className="flex max-h-44 flex-col overflow-y-auto">
              {options.members.map((person) => (
                <label key={person.userId} className={row}>
                  <input
                    type="checkbox"
                    className={box}
                    checked={Boolean(notice.userIds?.includes(person.userId))}
                    onChange={(event) =>
                      save({
                        userIds: toggle(notice.userIds, person.userId, event.target.checked),
                      })
                    }
                  />
                  <span className="min-w-0 break-words">{person.name}</span>
                </label>
              ))}
            </div>
          </div>
        ) : (
          <p role={failed ? "alert" : "status"} className="text-xs text-muted-foreground">
            {failed ? t("loadFailed") : t("loading")}
          </p>
        )}
        <p className="text-xs text-muted-foreground">{t("delivery")}</p>
        {options && !options.emailScheduled ? (
          <p className="text-xs text-danger-rust">{t("noScheduler")}</p>
        ) : null}
      </fieldset>
    </details>
  );
}

export const teamNoticeSection: StageSection = {
  id: teamNoticeSetting.id,
  order: teamNoticeSetting.order,
  region: "block",
  Component: TeamNoticeFields,
};
