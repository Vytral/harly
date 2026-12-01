"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import {
  columnPriority,
  DataTableCard,
  DataTableRow,
  dataTable,
  dataTd,
  dataTh,
  FILTER_ALL,
  FilterBar,
  FilterChip,
  SearchPill,
  TotalLine,
} from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { StatusPill } from "@/components/ui/status-pill";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { candidateHref, pipelineOrigin } from "@/features/candidates/origin";
import {
  DaysInStageCell,
  LastActivityCell,
  NextInterviewCell,
} from "@/features/pipeline/application-cells";
import type { PipelineApplication, PipelineStage } from "@/features/pipeline/data";
import {
  countStageGroups,
  STAGE_GROUP_TONE,
  STAGE_GROUPS,
  stageGroupOf,
  type StageGroup,
} from "@/features/pipeline/stage-groups";
import { useApplicationStatusLabel, useStageLabel } from "@/features/pipeline/use-labels";
import { ShortDate } from "@/lib/date-hydration";
import { useEnumLabels } from "@/lib/enum-labels";
import { applicationTone } from "@/lib/status-tone";

/**
 * A job's applications (job page, Applications tab): five tiles by where the
 * applications stand, which filter the table below, then one dense row per
 * application with its stage and days there, owner, next interview, applied
 * date and last activity. A row opens the candidate on that application.
 */
export function JobApplicationsTab({
  jobId,
  stages,
  applications,
}: {
  jobId: string;
  stages: readonly PipelineStage[];
  applications: readonly PipelineApplication[];
}) {
  const t = useTranslations("jobs.applicationsTab");
  const stageLabel = useStageLabel();
  const statusLabel = useApplicationStatusLabel();
  const labels = useEnumLabels();
  const router = useRouter();
  const [group, setGroup] = useState<StageGroup | null>(null);
  const [stageId, setStageId] = useState<string>(FILTER_ALL);
  const [query, setQuery] = useState("");

  const rows = useMemo(
    () =>
      applications.map((application) => ({
        application,
        group: stageGroupOf({
          status: application.status,
          stages,
          currentStageId: application.currentStageId,
        }),
        stage: stages.find((stage) => stage.id === application.currentStageId) ?? null,
      })),
    [applications, stages],
  );
  const counts = countStageGroups(rows.map((row) => row.group));
  const origin = pipelineOrigin({ jobId });

  const needle = query.trim().toLowerCase();
  const visible = rows.filter(
    (row) =>
      (group === null || row.group === group) &&
      (stageId === FILTER_ALL || row.application.currentStageId === stageId) &&
      (!needle ||
        `${row.application.candidateFirstName} ${row.application.candidateLastName} ${row.application.candidateEmail}`
          .toLowerCase()
          .includes(needle)),
  );
  const stageOptions = [...stages].sort((a, b) => a.order - b.order);

  return (
    <div className="space-y-4">
      <StatTileRow label={t("groupsLabel")}>
        {STAGE_GROUPS.map((key) => (
          <StatTile
            key={key}
            kind="status"
            size="compact"
            tone={STAGE_GROUP_TONE[key]}
            label={t(`groups.${key}`)}
            value={counts[key]}
            muted={counts[key] === 0}
            selected={group === key}
            onSelect={() => setGroup((current) => (current === key ? null : key))}
          />
        ))}
      </StatTileRow>

      <DataTableCard>
        <FilterBar>
          <SearchPill
            value={query}
            onChange={setQuery}
            placeholder={t("search")}
            label={t("search")}
          />
          <FilterChip
            label={t("stage")}
            value={stageId}
            onChange={setStageId}
            options={stageOptions.map((stage) => stage.id)}
            labelMap={Object.fromEntries(stageOptions.map((stage) => [stage.id, stageLabel(stage.name)]))}
          />
        </FilterBar>
        <TotalLine total={visible.length} noun={t("applicationSingular")} pluralNoun={t("applicationPlural")} />
        {visible.length === 0 ? (
          <div className="border-t border-hairline px-5 py-4">
            <EmptyState variant="inline" title={applications.length === 0 ? t("empty") : t("noMatches")} />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className={dataTable}>
              <thead>
                <tr>
                  <th scope="col" className={dataTh}>{t("candidate")}</th>
                  <th scope="col" className={dataTh}>{t("stage")}</th>
                  <th scope="col" className={`${dataTh} ${columnPriority.lg}`}>{t("owner")}</th>
                  <th scope="col" className={dataTh}>{t("nextInterview")}</th>
                  <th scope="col" className={`${dataTh} ${columnPriority.xl}`}>{t("applied")}</th>
                  <th scope="col" className={`${dataTh} ${columnPriority.md}`}>{t("lastActivity")}</th>
                </tr>
              </thead>
              <tbody>
                {visible.map(({ application, stage }) => {
                  const href = candidateHref(application.candidateId, origin, application.id) as Route;
                  const name = `${application.candidateFirstName} ${application.candidateLastName}`;
                  const active = application.status === "active";
                  return (
                    <DataTableRow key={application.id} onActivate={() => router.push(href)} className="h-16">
                      <td className={`${dataTd} min-w-56`}>
                        <div className="flex min-w-0 items-center gap-3">
                          <UserAvatar
                            name={name}
                            src={application.candidateAvatarUrl}
                            fallbackSrcs={application.candidateAvatarFallbackSrcs}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <Link
                              href={href}
                              className="block truncate rounded-sm text-body font-medium text-near-ink underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-near-ink"
                            >
                              {name}
                            </Link>
                            <p className="truncate text-caption text-soft-ink">
                              {application.source
                                ? labels.applicationSource(application.source)
                                : (application.candidateHeadline ?? application.candidateEmail)}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className={`${dataTd} whitespace-nowrap`}>
                        {active ? (
                          <div className="flex flex-col">
                            <span className="text-body text-near-ink">
                              {stage ? stageLabel(stage.name) : "—"}
                            </span>
                            <DaysInStageCell
                              enteredAt={application.lastStageMovedAt ?? application.createdAt}
                              slaDays={application.slaDays}
                              className="text-caption"
                            />
                          </div>
                        ) : (
                          <StatusPill tone={applicationTone(application.status) ?? "neutral"} size="sm">
                            {statusLabel(application.status)}
                          </StatusPill>
                        )}
                      </td>
                      <td className={`${dataTd} ${columnPriority.lg} whitespace-nowrap text-small`}>
                        {application.ownerName ? (
                          <span className="text-near-ink">{application.ownerName}</span>
                        ) : (
                          <span className="text-faint-ink">—</span>
                        )}
                      </td>
                      <td className={`${dataTd} whitespace-nowrap`}>
                        {active ? (
                          <NextInterviewCell
                            nextInterviewAt={application.nextInterviewAt}
                            needsOutcome={application.interviewNeedsOutcome}
                          />
                        ) : (
                          <span className="text-small text-faint-ink">—</span>
                        )}
                      </td>
                      <td className={`${dataTd} ${columnPriority.xl} whitespace-nowrap text-small text-soft-ink tabular-nums`}>
                        <ShortDate value={application.appliedAt} />
                      </td>
                      <td className={`${dataTd} ${columnPriority.md} whitespace-nowrap`}>
                        <LastActivityCell at={application.lastActivityAt} />
                      </td>
                    </DataTableRow>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DataTableCard>
    </div>
  );
}
