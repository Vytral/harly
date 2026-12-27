"use client";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { useId, useMemo, useState, useTransition } from "react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEnumLabels } from "@/lib/enum-labels";
import { stageLabel } from "@/features/pipeline/stage-label";
import {
  ArrowRightLeft,
  CheckCircle2,
  Mail,
  MoreHorizontal,
  RotateCcw,
  Search,
  User,
  UserMinus,
  UserPlus,
  XCircle,
} from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import {
  bulkMoveApplications,
  updateApplicationStatus,
} from "@/features/pipeline/actions";
import { decisionConfirmCopy, type DecisionStatus } from "@/features/pipeline/confirmation";
import { terminalOutcomeOfStage } from "@/features/pipeline/terminal-stage";
import { stageMoveOffersEmail } from "@/features/pipeline/stage-email-offer";
import { StageEmailMoveDialog } from "@/features/pipeline/StageEmailMoveDialog";
import { matchesSearch } from "@/features/pipeline/board-state";
import { matchesOwnership } from "@/features/pipeline/board-filters";
import { OwnershipFilterToggles } from "@/features/pipeline/OwnershipFilterToggles";
import { AssignOwnerDialog } from "@/features/candidates/AssignOwnerDialog";
import { isOverSla } from "@/features/pipeline/sla";
import { useMirrorToUrl } from "@/features/pipeline/url-state";
import {
  RejectDialog,
  type RejectTarget,
} from "@/features/rejection-reasons/RejectDialog";
import { candidateHref, pipelineOrigin } from "@/features/candidates/origin";
import type {
  PipelineApplication,
  PipelineStage,
} from "@/features/pipeline/data";
import { ApplicationStatusBadge } from "@/components/ui/StatusBadge";
import { PipelineSpine } from "@/components/ui/PipelineSpine";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ShortDate } from "@/lib/date-hydration";
import { bulkHireBlock } from "@/features/applications/next-steps";
import { bulkActionPolicy, bulkDestinationState } from "@/features/pipeline/bulk-actions";
import { BulkLimitNotice, useBulkBlockText } from "@/features/pipeline/BulkSelectionNotice";
import { WithGateReason } from "@/features/applications/gate-ui";
import {
  HireWithoutOfferDialog,
  type HireWithoutOfferTarget,
} from "@/features/applications/HireWithoutOfferDialog";
import { cn } from "@/lib/utils";

type PipelineListProps = {
  stages: PipelineStage[];
  applications: PipelineApplication[];
  /** The signed-in user, for the "My candidates" filter. */
  currentUserId: string;
  /** The viewer is on this job's hiring team. */
  onHiringTeam: boolean;
  /** May set owners (candidates:edit); the server checks again. */
  canAssignOwner: boolean;
};

const ALL = "__all__";

export function PipelineList({
  stages,
  applications,
  currentUserId,
  onHiringTeam,
  canAssignOwner,
}: PipelineListProps) {
  const router = useRouter();
  const confirm = useConfirm();
  const searchParams = useSearchParams();
  // Stage tab and search live in the URL (?stage=<id>&q=…), so "Back" from a
  // candidate restores them and the candidate's pager walks the same list.
  const [activeStage, setActiveStage] = useState<string>(() => {
    const fromUrl = searchParams.get("stage");
    return fromUrl && stages.some((stage) => stage.id === fromUrl) ? fromUrl : ALL;
  });
  const [query, setQuery] = useState(() => searchParams.get("q") ?? "");
  const [mine, setMine] = useState(() => searchParams.get("mine") === "1");
  const [overSla, setOverSla] = useState(() => searchParams.get("stalled") === "1");
  const [ownerOpen, setOwnerOpen] = useState(false);
  const tOwner = useTranslations("features.candidates.ownership");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectTargets, setRejectTargets] = useState<RejectTarget[]>([]);
  const [hireWithoutOffer, setHireWithoutOffer] = useState<HireWithoutOfferTarget | null>(null);
  const [emailMove, setEmailMove] = useState<{ ids: string[]; stage: PipelineStage } | null>(null);
  const t = useTranslations("features.pipeline.PipelineList");
  const labels = useEnumLabels();
  const tGate = useTranslations("features.applications.gating");
  const confirmMessages = useTranslations("labels.pipeline.confirmation");
  const tStages = useTranslations("labels.pipeline.stages");
  const selectAllId = useId();
  const [isPending, startTransition] = useTransition();

  const workspaceId = applications[0]?.workspaceId ?? "";
  const jobId = applications[0]?.jobId ?? "";
  const origin = useMemo(
    () =>
      pipelineOrigin({
        jobId,
        stage: activeStage === ALL ? null : activeStage,
        q: query,
        mine,
        stalled: overSla,
      }),
    [jobId, activeStage, query, mine, overSla],
  );

  // Mirror the filters into the URL without a server round trip.
  useMirrorToUrl({
    stage: origin.stage ?? null,
    q: origin.q ?? null,
    mine: mine ? "1" : null,
    stalled: overSla ? "1" : null,
  });
  const stageById = useMemo(
    () => new Map(stages.map((s) => [s.id, s])),
    [stages],
  );
  const orderedStages = useMemo(
    () => stages.slice().sort((a, b) => a.order - b.order),
    [stages],
  );
  const orderedSpineStages = useMemo(
    () =>
      stages
        .slice()
        .sort((a, b) => a.order - b.order)
        .map((s) => ({ id: s.id, name: s.name, kind: s.kind })),
    [stages],
  );

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of applications) {
      map.set(a.currentStageId, (map.get(a.currentStageId) ?? 0) + 1);
    }
    return map;
  }, [applications]);

  const filtered = useMemo(() => {
    // The same word-by-word match as the board and the candidate's pager.
    return applications.filter(
      (a) =>
        (activeStage === ALL || a.currentStageId === activeStage) &&
        matchesSearch(a, query) &&
        matchesOwnership(a, { mine, overSla }, currentUserId, { onHiringTeam }),
    );
  }, [applications, activeStage, query, mine, overSla, currentUserId, onHiringTeam]);

  const allVisibleSelected =
    filtered.length > 0 && filtered.every((a) => selected.has(a.id));

  function toggleAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) filtered.forEach((a) => next.delete(a.id));
      else filtered.forEach((a) => next.add(a.id));
      return next;
    });
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const selectedIds = useMemo(
    () => filtered.filter((a) => selected.has(a.id)).map((a) => a.id),
    [filtered, selected],
  );

  const applicationsById = useMemo(
    () => new Map(applications.map((application) => [application.id, application])),
    [applications],
  );

  function rejectTargetsFor(ids: string[]): RejectTarget[] {
    return ids.flatMap((id) => {
      const application = applicationsById.get(id);
      return application
        ? [
            {
              applicationId: application.id,
              candidateName: `${application.candidateFirstName} ${application.candidateLastName}`,
              avatarUrl: application.candidateAvatarUrl,
              jobTitle: application.jobTitle,
            },
          ]
        : [];
    });
  }

  function finish(result: { success: boolean; error?: string }, kind: "moved" | "updated", count: number) {
    if (result.success) {
      toast.success(
        kind === "moved" ? t("movedCount", { count }) : t("updatedCount", { count }),
      );
      setSelected(new Set());
      router.refresh();
    } else {
      toast.error(result.error ?? t("updateFailed"));
    }
  }

  /**
   * Hire, reject, withdraw or reactivate. Rejecting, one candidate or many,
   * always goes through RejectDialog (reason, email choice); every other
   * decision is confirmed the same way wherever it starts.
   */
  async function applyStatus(ids: string[], status: DecisionStatus | "rejected") {
    if (ids.length === 0) return;
    if (status === "rejected") {
      setRejectTargets(rejectTargetsFor(ids));
      setRejectOpen(true);
      return;
    }
    const first = ids.length === 1 ? applicationsById.get(ids[0]) : undefined;
    // Hiring needs an accepted offer: one application without it goes through
    // the explicit "hire without an offer" path; a selection must all qualify.
    if (status === "hired") {
      const rows = ids.flatMap((id) => applicationsById.get(id) ?? []);
      if (first && first.status === "active" && !first.hasAcceptedOffer) {
        setHireWithoutOffer({
          applicationId: first.id,
          candidateName: `${first.candidateFirstName} ${first.candidateLastName}`,
          avatarUrl: first.candidateAvatarUrl,
          jobTitle: first.jobTitle,
        });
        return;
      }
      if (bulkHireBlock(rows)) {
        toast.error(tGate("bulkHireNeedsOffers"));
        return;
      }
    }
    if (
      !(await confirm(
        decisionConfirmCopy(
          confirmMessages,
          status,
          ids.length,
          first
            ? {
                name: `${first.candidateFirstName} ${first.candidateLastName}`,
                job: first.jobTitle,
              }
            : undefined,
        ),
      ))
    ) {
      return;
    }
    startTransition(async () => {
      const result = await updateApplicationStatus({
        applicationIds: ids,
        workspaceId,
        status,
      });
      finish(result, "updated", ids.length);
    });
  }

  /**
   * Move to a stage. A hired, rejected or withdrawn destination is a decision,
   * not a move: it goes through the status path with its dialog or
   * confirmation instead of silently closing the application.
   */
  function moveToStage(ids: string[], stage: PipelineStage) {
    if (ids.length === 0) return;
    const outcome = terminalOutcomeOfStage(stage);
    if (outcome) {
      void applyStatus(ids, outcome);
      return;
    }
    // A move never emails the candidate unless the recruiter opts in; a stage
    // that suggests an email (forward move) asks first.
    const offersEmail = ids.some((id) =>
      stageMoveOffersEmail({
        fromOrder: stages.find((s) => s.id === applicationsById.get(id)?.currentStageId)?.order ?? null,
        toStage: { order: stage.order, candidateUpdatesEnabled: stage.emailConfig.candidateUpdatesEnabled },
      }),
    );
    if (offersEmail) {
      setEmailMove({ ids, stage });
      return;
    }
    runMove(ids, stage);
  }

  /** `notifyCandidate` is omitted when nobody was asked. */
  function runMove(ids: string[], stage: PipelineStage, notifyCandidate?: boolean) {
    startTransition(async () => {
      const result = await bulkMoveApplications({
        applicationIds: ids,
        toStageId: stage.id,
        workspaceId,
        notifyCandidate,
      });
      finish(result, "moved", ids.length);
      setEmailMove(null);
    });
  }

  const selectedRows = selectedIds.flatMap((id) => applicationsById.get(id) ?? []);
  const policy = bulkActionPolicy(selectedRows, { canAssignOwner });
  const blocked = useBulkBlockText(selectedIds.length);

  return (
    <Card className="gap-0 py-0">
      {/* Toolbar: pill stage tabs + search */}
      <div className="flex flex-wrap items-center gap-3 px-4 py-4 sm:px-5">
        <div
          role="tablist"
          aria-label={t("filterByStage")}
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto"
        >
          <StageTab
            label={t("all")}
            count={applications.length}
            active={activeStage === ALL}
            onClick={() => setActiveStage(ALL)}
          />
          {orderedStages.map((stage) => (
              <StageTab
                key={stage.id}
                label={stageLabel(stage.name, tStages)}
                count={counts.get(stage.id) ?? 0}
                active={activeStage === stage.id}
                onClick={() => setActiveStage(stage.id)}
              />
            ))}
        </div>
        <OwnershipFilterToggles
          mine={mine}
          overSla={overSla}
          onMineChange={(value) => {
            setMine(value);
            setSelected(new Set());
          }}
          onOverSlaChange={(value) => {
            setOverSla(value);
            setSelected(new Set());
          }}
        />
        <div className="relative w-full sm:w-64">
          <Search aria-hidden className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-soft-ink" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("searchPlaceholder")}
            aria-label={t("searchLabel")}
            className="h-9 rounded-full border-transparent bg-card-inset pl-9 shadow-none"
          />
        </div>
      </div>

      {/* Bulk bar */}
      {selectedIds.length > 0 ? (
        <div className="mx-4 mb-3 flex flex-wrap items-center gap-2 rounded-[var(--radius-inner)] bg-lime-wash px-3 py-2 duration-200 animate-in fade-in slide-in-from-top-1 sm:mx-5">
          <span className="text-sm font-medium text-near-ink">{t("selectedCount", { count: selectedIds.length })}</span>
          <div className="ml-auto flex flex-wrap gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" disabled={isPending}>
                  <ArrowRightLeft className="size-4" />
                  {t("moveToStage")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>{t("moveTo")}</DropdownMenuLabel>
                {orderedStages.map((stage) => {
                  const state = bulkDestinationState(policy, terminalOutcomeOfStage(stage), selectedIds.length);
                  return (
                    <DropdownMenuItem
                      key={stage.id}
                      disabled={state.state !== "allowed"}
                      onSelect={() => moveToStage(selectedIds, stage)}
                    >
                      <span>
                        {stageLabel(stage.name, tStages)}
                        {state.state === "disabled" ? (
                          <span className="block max-w-56 text-xs font-normal text-soft-ink">{blocked.message(state)}</span>
                        ) : null}
                      </span>
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
            <WithGateReason {...blocked.gate(policy.hire)}>
              <Button
                size="sm"
                variant="outline"
                disabled={isPending || policy.hire.state !== "allowed"}
                onClick={() => void applyStatus(selectedIds, "hired")}
              >
                <CheckCircle2 className="size-4 text-success-olive" />
                {t("hire")}
              </Button>
            </WithGateReason>
            <WithGateReason {...blocked.gate(policy.reject)}>
              <Button
                size="sm"
                variant="outline"
                disabled={isPending || policy.reject.state !== "allowed"}
                onClick={() => void applyStatus(selectedIds, "rejected")}
              >
                <XCircle className="size-4 text-destructive" />
                {t("reject")}
              </Button>
            </WithGateReason>
            {policy.reactivate.state !== "hidden" ? (
              <WithGateReason {...blocked.gate(policy.reactivate)}>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isPending || policy.reactivate.state !== "allowed"}
                  onClick={() => void applyStatus(selectedIds, "active")}
                >
                  <RotateCcw className="size-4" />
                  {t("reactivate")}
                </Button>
              </WithGateReason>
            ) : null}
            {policy.assignOwner.state !== "hidden" ? (
              <WithGateReason {...blocked.gate(policy.assignOwner)}>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isPending || policy.assignOwner.state !== "allowed"}
                  onClick={() => setOwnerOpen(true)}
                >
                  <UserPlus className="size-4" />
                  {tOwner("bulkAction")}
                </Button>
              </WithGateReason>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              {t("clear")}
            </Button>
          </div>
          <BulkLimitNotice
            count={selectedIds.length}
            canAssignOwner={canAssignOwner}
            onKeepFirst={(max) => setSelected(new Set(selectedIds.slice(0, max)))}
          />
        </div>
      ) : null}

      {/* Rows */}
      <div className="overflow-hidden rounded-b-[var(--radius-card)]">
        <div className="flex items-center gap-3 border-y border-hairline px-4 py-2.5 sm:px-5">
          <Checkbox
            id={selectAllId}
            checked={allVisibleSelected}
            onCheckedChange={toggleAll}
            aria-label={t("selectAllVisible", { count: filtered.length })}
          />
          <label htmlFor={selectAllId} className="text-[12.5px] font-medium text-soft-ink">{t("selectAllVisible", { count: filtered.length })}</label>
          <span className="type-col-head ml-auto hidden uppercase sm:block">{t("stageHeader")}</span>
        </div>
        <div className="divide-y divide-hairline">
          {filtered.map((a) => {
            const fullName = `${a.candidateFirstName} ${a.candidateLastName}`;
            const isSelected = selected.has(a.id);
            const currentStage = stageById.get(a.currentStageId);
            const href = candidateHref(a.candidateId, origin, a.id);
            const stageName = currentStage?.name ?? t("unknownStage");
            return (
              <div
                key={a.id}
                role="button"
                tabIndex={0}
                aria-label={t("openProfile", { name: fullName })}
                data-state={isSelected ? "selected" : undefined}
                onClick={() => router.push(href as Route)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    router.push(href as Route);
                  }
                }}
                className="group grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-3.5 transition-colors hover:bg-row-wash/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-near-ink data-[state=selected]:bg-lime-wash sm:px-5 sm:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,1fr)_auto]"
              >
                <div onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={isSelected}
                    onCheckedChange={() => toggleOne(a.id)}
                    aria-label={t("selectCandidate", { name: fullName })}
                  />
                </div>
                <Link
                  href={href as Route}
                  onClick={(event) => event.stopPropagation()}
                  className="flex min-w-0 items-center gap-3"
                >
                  <UserAvatar
                    name={fullName}
                    src={a.candidateAvatarUrl}
                    fallbackSrcs={a.candidateAvatarFallbackSrcs}
                    size="sm"
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium text-near-ink">
                      {fullName}
                    </p>
                    <p className="truncate text-xs text-soft-ink">
                      {a.source ? t("emailVia", { email: a.candidateEmail, source: labels.applicationSource(a.source) }) : a.candidateEmail}
                    </p>
                  </div>
                </Link>
                <div className="col-start-2 min-w-0 sm:col-auto">
                  <p className="text-xs font-medium text-near-ink">{stageLabel(stageName, tStages)}</p>
                  <PipelineSpine
                    current={stageName}
                    currentId={a.currentStageId}
                    currentKind={currentStage?.kind ?? null}
                    stages={orderedSpineStages}
                    className="mt-1.5 max-w-40"
                  />
                  <p className="mt-1 text-xs text-soft-ink">
                    {t.rich("applied", { date: () => <ShortDate value={a.appliedAt} /> })}
                    {a.ownerName ? ` · ${tOwner("ownerChip", { name: a.ownerName })}` : ""}
                  </p>
                  {isOverSla({
                    status: a.status,
                    enteredAt: a.lastStageMovedAt ?? a.createdAt,
                    slaDays: a.slaDays,
                  }) ? (
                    <p className="mt-0.5 text-xs font-medium text-warning-clay">{t("overSla")}</p>
                  ) : null}
                </div>
                <div
                  className="col-start-2 flex items-center gap-1 sm:col-auto sm:self-center"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                >
                  <ApplicationStatusBadge status={a.status} />
                  <RowActions
                    name={fullName}
                    status={a.status}
                    stages={orderedStages}
                    currentStageId={a.currentStageId}
                    profileHref={href}
                    emailHref={candidateHref(a.candidateId, origin, a.id, "communication")}
                    disabled={isPending}
                    hasAcceptedOffer={a.hasAcceptedOffer}
                    onMove={(stage) => moveToStage([a.id], stage)}
                    onStatus={(status) => void applyStatus([a.id], status)}
                  />
                </div>
              </div>
            );
          })}
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
              <Search className="size-5 text-quiet-mist" />
              <p className="text-sm text-soft-ink">
                {t("noCandidates")}
              </p>
            </div>
          ) : null}
        </div>
      </div>

      <AssignOwnerDialog
        open={ownerOpen}
        onOpenChange={setOwnerOpen}
        applicationIds={selectedIds}
        subject={tOwner("bulkSubject", { count: selectedIds.length })}
        onDone={() => setSelected(new Set())}
      />

      <RejectDialog
        open={rejectOpen}
        onOpenChange={setRejectOpen}
        targets={rejectTargets}
        onRejected={() => setSelected(new Set())}
      />

      <StageEmailMoveDialog
        open={emailMove !== null}
        onOpenChange={(open) => {
          if (!open) setEmailMove(null);
        }}
        workspaceId={workspaceId}
        stageId={emailMove?.stage.id ?? ""}
        stageName={emailMove ? stageLabel(emailMove.stage.name, tStages) : ""}
        applicationIds={emailMove?.ids ?? []}
        candidateName={
          emailMove?.ids.length === 1
            ? (() => {
                const target = applicationsById.get(emailMove.ids[0]);
                return target ? `${target.candidateFirstName} ${target.candidateLastName}` : "";
              })()
            : undefined
        }
        pending={isPending}
        onConfirm={(notify) => emailMove && runMove(emailMove.ids, emailMove.stage, notify)}
      />

      <HireWithoutOfferDialog
        open={hireWithoutOffer !== null}
        onOpenChange={(open) => {
          if (!open) setHireWithoutOffer(null);
        }}
        target={hireWithoutOffer}
        onHired={() => {
          setSelected(new Set());
          router.refresh();
        }}
      />
    </Card>
  );
}

function RowActions({
  name,
  status,
  stages,
  currentStageId,
  profileHref,
  emailHref,
  disabled,
  hasAcceptedOffer,
  onMove,
  onStatus,
}: {
  name: string;
  /** Hire is "Mark as hired" with an accepted offer, otherwise the explicit path. */
  hasAcceptedOffer: boolean;
  status: PipelineApplication["status"];
  stages: PipelineStage[];
  currentStageId: string;
  profileHref: string;
  emailHref: string;
  disabled: boolean;
  onMove: (stage: PipelineStage) => void;
  onStatus: (status: DecisionStatus | "rejected") => void;
}) {
  const t = useTranslations("features.pipeline.PipelineList");
  const tStages = useTranslations("labels.pipeline.stages");
  const tGate = useTranslations("features.applications.gating");
  const active = status === "active";
  const reopenable = status === "rejected" || status === "withdrawn";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-8 text-soft-ink"
          aria-label={t("actionsFor", { name })}
          disabled={disabled}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem asChild>
          <Link href={profileHref as Route}>
            <User className="size-4" />
            {t("viewProfile")}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href={emailHref as Route}>
            <Mail className="size-4" />
            {t("sendEmail")}
          </Link>
        </DropdownMenuItem>
        {active ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <ArrowRightLeft className="size-4" />
              {t("moveToStageItem")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {stages.map((stage) => (
                <DropdownMenuItem
                  key={stage.id}
                  disabled={stage.id === currentStageId}
                  onSelect={() => onMove(stage)}
                >
                  {stageLabel(stage.name, tStages)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
        {active || reopenable ? <DropdownMenuSeparator /> : null}
        {active ? (
          <>
            <DropdownMenuItem onSelect={() => onStatus("hired")}>
              <CheckCircle2 className="size-4 text-success-olive" />
              {hasAcceptedOffer ? t("hireItem") : tGate("hireWithoutOffer")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onStatus("withdrawn")}>
              <UserMinus className="size-4" />
              {t("withdrawItem")}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => onStatus("rejected")}>
              <XCircle className="size-4" />
              {t("rejectItem")}
            </DropdownMenuItem>
          </>
        ) : reopenable ? (
          <DropdownMenuItem onSelect={() => onStatus("active")}>
            <RotateCcw className="size-4" />
            {t("reactivateItem")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function StageTab({
  label,
  count,
  active,
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "flex h-9 shrink-0 items-center gap-2 rounded-full px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
        active
          ? "bg-near-ink text-pure-snow"
          : "bg-soft-kraft text-soft-ink hover:bg-row-wash hover:text-near-ink",
      )}
    >
      {label}
      <span
        className={cn(
          "min-w-5 rounded-full px-1.5 text-center text-[11px] tabular-nums",
          active ? "bg-pure-snow/20 text-pure-snow" : "bg-pure-snow text-soft-ink",
        )}
      >
        {count}
      </span>
    </button>
  );
}
