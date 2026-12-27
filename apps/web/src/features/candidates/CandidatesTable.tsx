"use client";

import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useTransition,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import type { Route } from "next";
import {
  Archive,
  ArrowRightLeft,
  CheckCircle2,
  Download,
  Mail,
  MoreHorizontal,
  RotateCcw,
  Search,
  ShieldAlert,
  Tag,
  Trash2,
  User,
  UserPlus,
  Users,
  XCircle,
  ClipboardPlus,
  MessageSquare,
  Link2,
} from "lucide-react";
import { AssignOwnerDialog } from "@/features/candidates/AssignOwnerDialog";
import { toast } from "@/lib/notification-island/toast";

import {
  bulkTrashCandidatesAction,
  bulkUpdateCandidateStatusAction,
  exportCandidateDirectoryAction,
  trashCandidateAction,
} from "@/features/candidates/actions";
import { addToPoolAction, removeFromPoolAction } from "@/features/pool/actions";
import {
  CANDIDATE_FILTER_KEYS,
  hasApplicationFilters,
  parseCandidateFilter,
  type CandidateFilterKey,
} from "@/features/filters/candidate-filter";
import { loadCandidateRowsAction } from "@/features/filters/actions";
import { UNAVAILABLE_ID } from "@/features/saved-views/shared";
import { useFacets } from "@/features/filters/use-facets";
import { useEnumLabels } from "@/lib/enum-labels";
import { reviewSessionHref } from "@/features/review-session/shared";
import type { FacetKey, FacetOption } from "@/features/filters/facet-keys";
import { mergeRows } from "@/features/filters/merge-rows";
import { decisionConfirmCopy } from "@/features/pipeline/confirmation";
import { useApplicationStatusLabel, useStageLabel } from "@/features/pipeline/use-labels";
import {
  ApplicationChoiceDialog,
  type ApplicationChoiceRow,
} from "@/features/candidates/ApplicationChoiceDialog";
import { toSafeCsv } from "@/lib/csv";
import { candidateHref, directoryOrigin } from "@/features/candidates/origin";
import { BulkEmailDrawer } from "@/features/candidates/BulkEmailDrawer";
import { BulkDialog, type BulkRequest } from "@/features/bulk/BulkDialog";
import { BulkFeedbackDialog } from "@/features/feedback/BulkFeedbackDialog";
import { useCopyReviewLink } from "@/features/feedback/ShareReviewButton";
import { BulkRuns } from "@/features/bulk/BulkRuns";
import { APPLICATION_ACTIONS, type BulkActionKind } from "@/features/bulk/types";
import { MAX_BULK_APPLICATIONS, MAX_OWNER_BULK } from "@/features/pipeline/bulk-limits";
import {
  RejectDialog,
  type RejectTarget,
} from "@/features/rejection-reasons/RejectDialog";
import type { EmailTemplateOption } from "@/features/candidates/EmailDrawer";
import { ReferralBadge } from "@/features/candidates/referrals/ReferralBadge";
import type { WorkspaceMemberOption } from "@/features/jobs/hiring-team-data";
import { ApplicationStatusBadge } from "@/components/ui/StatusBadge";
import { PipelineSpine } from "@/components/ui/PipelineSpine";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusPill } from "@/components/ui/status-pill";
import {
  BulkAction,
  BulkActionBar,
  DataTable,
  DataTableCard,
  FilterChip,
  useSelection,
  type Column,
  type Sort,
} from "@/components/ui/data-table";
import { Filters, type FilterDef } from "@/components/ui/filters";
import { useUrlFilters } from "@/components/ui/use-url-filters";
import { useDeclaredShortcut } from "@/components/dashboard/shortcuts/useShortcut";
import { FollowUpDialog } from "@/features/candidates/FollowUpDialog";
import { onFollowUpKey } from "@/features/tasks/follow-up-key";
import { BookmarkSimpleIcon } from "@/components/ui/icons/phosphor";
import { bulkHireBlock } from "@/features/applications/next-steps";
import { WithGateReason } from "@/features/applications/gate-ui";
import {
  HireWithoutOfferDialog,
  type HireWithoutOfferTarget,
} from "@/features/applications/HireWithoutOfferDialog";
import { cn } from "@/lib/utils";

export type CandidateRow = {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  location: string | null;
  avatarUrl: string | null;
  avatarFallbackSrcs: string[];
  role: string | null;
  department: string | null;
  stage: string | null;
  status: "active" | "hired" | "rejected" | "withdrawn" | null;
  source: string | null;
  tags: string[];
  /** Epoch millis for sorting (null when no application). */
  appliedAt: number | null;
  /** Pre-formatted label (computed server-side to avoid hydration drift). */
  appliedLabel: string | null;
  applicationId: string | null;
  /** Owner of the application the row stands for. */
  ownerId: string | null;
  ownerName: string | null;
  /** That application is active and past its stage's SLA. */
  overSla: boolean;
  /**
   * Applications the row's actions can target: those passing the active
   * application filters (all of them with none), newest first. More than one
   * means an action asks which application it applies to.
   */
  applications: Array<{
    applicationId: string;
    jobTitle: string;
    stageName: string | null;
    status: "active" | "hired" | "rejected" | "withdrawn";
    /** An offer on it was accepted: it may be hired. */
    hasAcceptedOffer: boolean;
  }>;
  /** Epoch millis of last candidate update. */
  updatedAt: number;
  inPool: boolean;
  /** Has a pending or in-progress data-export/erasure request awaiting review. */
  hasOpenPrivacyRequest: boolean;
  isReferred: boolean;
  isFeaturedReferral: boolean;
};

type SortKey = "recent" | "oldest" | "modified" | "name";

export type CandidateTableTotal = { value: number; capped: boolean };

function candidateToCsvRow(row: CandidateRow): string[] {
  return [
    row.fullName,
    row.email,
    row.phone ?? "",
    row.location ?? "",
    row.role ?? "",
    row.department ?? "",
    row.stage ?? "",
    row.status ?? "",
    row.source ?? "",
    row.tags.join("; "),
    row.appliedAt ? new Date(row.appliedAt).toISOString().slice(0, 10) : "",
  ];
}

// Leading BOM helps Excel detect UTF-8 (accented names, etc.) on download.
/** The most people the email composer takes; more are emailed in the background. */
const MAX_BULK_EMAIL = 50;

const UTF8_BOM = String.fromCharCode(0xfeff);

function downloadCsv(filename: string, rows: string[][]) {
  const csv = toSafeCsv(rows);
  const blob = new Blob([UTF8_BOM + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

type RowApplication = CandidateRow["applications"][number];
type RowAction = "hired" | "hiredWithoutOffer" | "rejected" | "active";

/**
 * Which of a row's applications each action applies to, from the step gates
 * (features/applications/next-steps): hire needs an accepted offer, the
 * explicit path covers active ones without it, reject needs an open
 * application, reactivate a rejected or withdrawn one.
 */
const ROW_ACTION_ELIGIBLE: Record<RowAction, (application: RowApplication) => boolean> = {
  hired: (application) => bulkHireBlock([application]) === null,
  hiredWithoutOffer: (application) => bulkHireBlock([application]) === "needsAcceptedOffer",
  rejected: (application) => application.status === "active",
  active: (application) => application.status === "rejected" || application.status === "withdrawn",
};

const SORT_KEY = ["sort"] as const;

type ListState = {
  /** The server rows this state started from. */
  source: CandidateRow[];
  search: string;
  rows: CandidateRow[];
  cursor: string | null;
  /** More than the first page is showing. */
  extended: boolean;
  /** The server rendered again: what "load more" added must be read again. */
  stale: boolean;
};

/**
 * The first page comes from the server render; "load more" appends to it. A new
 * filter starts over, a refresh after an action reads the same rows again.
 */
function useCandidateRows(first: CandidateRow[], firstCursor: string | null, search: string) {
  const fresh = (): ListState => ({
    source: first,
    search,
    rows: first,
    cursor: firstCursor,
    extended: false,
    stale: false,
  });
  const [state, setState] = useState(fresh);
  if (state.source !== first) {
    setState(
      state.extended && state.search === search
        ? { ...state, source: first, stale: true }
        : fresh(),
    );
  }
  const [loading, startLoading] = useTransition();
  const tx = useTranslations("features.candidateFilters");

  const reload = useEffectEvent(() => {
    const limit = Math.min(state.rows.length, 500);
    startLoading(async () => {
      try {
        const page = await loadCandidateRowsAction({ search, limit });
        setState((current) =>
          current.search === search
            ? { ...current, rows: page.rows, cursor: page.nextCursor, stale: false }
            : current,
        );
      } catch {
        toast.error(tx("couldNotLoad"));
      }
    });
  });
  useEffect(() => {
    if (state.stale) reload();
  }, [state.stale, state.source]);

  function loadMore() {
    const cursor = state.cursor;
    if (!cursor) return;
    startLoading(async () => {
      try {
        const page = await loadCandidateRowsAction({ search, cursor });
        setState((current) =>
          current.search === search && current.cursor === cursor
            ? {
                ...current,
                rows: mergeRows(current.rows, page.moved, page.rows),
                cursor: page.nextCursor,
                extended: true,
              }
            : current,
        );
      } catch {
        toast.error(tx("couldNotLoad"));
      }
    });
  }

  return { rows: state.rows, hasMore: state.cursor !== null, loading, loadMore };
}

export function CandidatesTable({
  rows: firstRows,
  nextCursor = null,
  total,
  search = "",
  emailTemplates = [],
  access,
}: {
  /** What the viewer may do. Omitted means everything (the server still checks). */
  access?: {
    canReject?: boolean;
    canDelete?: boolean;
    canMove?: boolean;
    canExport?: boolean;
    canAssignOwner?: boolean;
    canFollowUp?: boolean;
    canAskFeedback?: boolean;
    canReadTasks?: boolean;
  };
  rows: CandidateRow[];
  nextCursor?: string | null;
  total?: CandidateTableTotal;
  /** The canonical query string the rows were read with. */
  search?: string;
  emailTemplates?: EmailTemplateOption[];
  manualCandidate?: {
    workspaceId: string;
    members: WorkspaceMemberOption[];
    currentUserId: string;
  };
}) {
  const t = useTranslations("candidates.table");
  const tConfirm = useTranslations("labels.pipeline.confirmation");
  const tx = useTranslations("features.candidates.candidatesTable");
  const tFilter = useTranslations("features.candidateFilters");
  const tReview = useTranslations("features.reviewSession.entry");
  const tChoice = useTranslations("features.candidates.applicationFocus");
  const stageLabel = useStageLabel();
  const statusLabel = useApplicationStatusLabel();
  const labels = useEnumLabels();
  const router = useRouter();
  const locale = useLocale();
  const canReject = access?.canReject !== false;
  const canDelete = access?.canDelete !== false;
  const canMove = access?.canMove !== false;
  const canExport = access?.canExport !== false;
  const canAssignOwner = access?.canAssignOwner !== false;
  const canFollowUp = access?.canFollowUp !== false;
  const canAskFeedback = access?.canAskFeedback === true;
  const [asking, setAsking] = useState<string[] | null>(null);
  const tFeedback = useTranslations("features.feedback.selection");
  const copyReviewLink = useCopyReviewLink();
  const [followUp, setFollowUp] = useState<CandidateRow | null>(null);
  useDeclaredShortcut("tasks.followUp");
  const followUpApplication = (row: CandidateRow) =>
    canFollowUp
      ? row.applications.find(
          (application) => application.applicationId === row.applicationId && application.status === "active",
        )
      : undefined;
  const tOwner = useTranslations("features.candidates.ownership");
  const tOwnership = useTranslations("features.pipeline.ownershipFilters");
  const [ownerOpen, setOwnerOpen] = useState(false);
  const list = useCandidateRows(firstRows, nextCursor, search);
  const rows = list.rows;
  const selection = useSelection(rows.map((row) => row.id), {
    total: total?.value,
    totalCapped: total?.capped,
    resetKey: search,
  });
  const [bulkRequest, setBulkRequest] = useState<BulkRequest | null>(null);
  const [bulkStarted, setBulkStarted] = useState<string | null>(null);
  const tBulk = useTranslations("features.bulk.actions");
  const selected = selection.selected;
  const [bulkEmailOpen, setBulkEmailOpen] = useState(false);
  const [rejectTargets, setRejectTargets] = useState<RejectTarget[]>([]);
  const [rejectFromBulk, setRejectFromBulk] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [hireWithoutOffer, setHireWithoutOffer] = useState<HireWithoutOfferTarget | null>(null);
  const tGate = useTranslations("features.applications.gating");
  // Rows whose application has to be chosen before an action can run.
  const [choice, setChoice] = useState<{
    rows: ApplicationChoiceRow[];
    resolve: (chosen: Map<string, string> | null) => void;
  } | null>(null);
  const [isPending, startTransition] = useTransition();
  const confirm = useConfirm();

  const url = useUrlFilters(CANDIDATE_FILTER_KEYS, { preserve: SORT_KEY });
  const filter = useMemo(() => parseCandidateFilter(new URLSearchParams(search)), [search]);
  const sortKey: SortKey = filter.sort ?? "recent";
  // Rows open the candidate with this list's URL filters, so the candidate
  // page's previous / next walk this list and "Back" restores it.
  const origin = useMemo(() => directoryOrigin(new URLSearchParams(search)), [search]);
  // With a job, stage, status or source filter a row stands for the matching
  // application, so its profile opens on that one.
  const profileHref = (row: CandidateRow) =>
    candidateHref(row.id, origin, hasApplicationFilters(filter) ? row.applicationId : null);

  const activeFacets = [...new Set(url.active.map((item) => item.key))].filter(
    (key): key is FacetKey => key === "job" || key === "owner" || key === "reason",
  );
  const { facets, load } = useFacets(activeFacets);

  const fixed = (values: readonly string[], label: (value: string) => string) =>
    values.map((value) => ({ value, label: label(value) }));
  const fromFacet = (key: FacetKey, extra: FacetOption[] = []) => {
    const loaded = facets[key];
    const options = [...extra, ...(Array.isArray(loaded) ? loaded : [])];
    // What is already chosen is listed even before its options arrive.
    for (const value of url.values[key]) {
      if (!options.some((option) => option.value === value)) {
        const unavailable = value === UNAVAILABLE_ID ? tFilter("unavailable") : value;
        options.push({ value, label: extra.find((option) => option.value === value)?.label ?? unavailable });
      }
    }
    return { options, loading: loaded === "loading" };
  };
  const select = (
    key: CandidateFilterKey,
    label: string,
    source: { options: FacetOption[]; loading?: boolean },
    more: { multiple?: boolean; neutral?: string; optional?: boolean } = {},
  ): FilterDef<CandidateFilterKey> => ({ key, label, kind: "select", multiple: true, ...source, ...more });

  const filterDefs: FilterDef<CandidateFilterKey>[] = [
    select("dept", t("department"), fromFacet("dept")),
    select("role", t("job"), fromFacet("role")),
    ...(url.values.job.length > 0 ? [select("job", tFilter("jobPosting"), fromFacet("job"))] : []),
    select("stage", t("stage"), fromFacet("stage")),
    select("status", t("status"), {
      options: fixed(["active", "hired", "rejected", "withdrawn"], (value) =>
        t(value as "active" | "hired" | "rejected" | "withdrawn"),
      ),
    }),
    select("source", t("source"), {
      ...fromFacet("source"),
      options: fromFacet("source").options.map(({ value }) => ({ value, label: labels.applicationSource(value) })),
    }),
    select("tag", t("tag"), fromFacet("tag")),
    { key: "mine", label: tOwnership("mine"), kind: "toggle" },
    { key: "stalled", label: tOwnership("overSla"), kind: "toggle" },
    select(
      "tagMode",
      tFilter("tagMode"),
      { options: fixed(["any", "all"], (value) => tFilter(`tagModes.${value}` as "tagModes.any")) },
      { multiple: false, neutral: "any", optional: true },
    ),
    select(
      "stageKind",
      tFilter("stageKind"),
      {
        options: fixed(
          ["applied", "screening", "interview", "offer", "hired", "rejected", "withdrawn", "custom"],
          (value) => tFilter(`stageKinds.${value}` as "stageKinds.applied"),
        ),
      },
      { optional: true },
    ),
    select(
      "owner",
      tOwner("ownerColumn"),
      fromFacet("owner", [
        { value: "me", label: tFilter("ownerMe") },
        { value: "none", label: tOwner("noOwner") },
      ]),
      { optional: true },
    ),
    select("skill", tFilter("skill"), fromFacet("skill"), { optional: true }),
    select("reason", tFilter("reason"), fromFacet("reason"), { optional: true }),
    { key: "appliedFrom", label: tFilter("appliedFrom"), kind: "date", optional: true },
    { key: "appliedTo", label: tFilter("appliedTo"), kind: "date", optional: true },
    { key: "stageDaysOver", label: tFilter("stageDaysOver"), kind: "number", optional: true },
    { key: "contactedBefore", label: tFilter("contactedBefore"), kind: "date", optional: true },
    ...(access?.canReadTasks === false
      ? []
      : [
          select(
            "followUp",
            tFilter("followUp"),
            { options: fixed(["due", "set", "none"], (value) => tFilter(`followUps.${value}` as "followUps.due")) },
            { multiple: false, optional: true },
          ),
        ]),
    { key: "inPool", label: t("inPool"), kind: "toggle", optional: true },
    { key: "referred", label: tFilter("referred"), kind: "toggle", optional: true },
  ];

  /** The pill added last: the one to drop when nothing matches. */
  const last = url.active.at(-1);
  const lastLabel = (() => {
    if (!last) return null;
    if (last.key === "q") return last.value;
    const def = filterDefs.find((item) => item.key === last.key);
    if (!def) return last.value;
    if (def.kind === "toggle") return def.label;
    const value =
      def.kind === "select"
        ? (def.options.find((option) => option.value === last.value)?.label ?? last.value)
        : last.value;
    return tFilter("pill", { label: def.label, value });
  })();
  const removeLast = () => {
    if (!last) return;
    url.set(last.key, url.values[last.key].filter((value) => value !== last.value));
  };

  /**
   * The application each row's action applies to. A row with one candidate
   * application (or whose filters leave one) resolves by itself; otherwise the
   * recruiter chooses, preselecting the application the row shows.
   */
  async function resolveTargets(
    targetRows: CandidateRow[],
    /** Only applications this action applies to (the step gate); rows keep their order. */
    eligible: (application: RowApplication) => boolean = () => true,
  ): Promise<RejectTarget[] | null> {
    const eligibleOf = (row: CandidateRow) => row.applications.filter(eligible);
    const ambiguous = targetRows.filter((row) => eligibleOf(row).length > 1);
    let chosen = new Map<string, string>();
    if (ambiguous.length > 0) {
      const answer = await new Promise<Map<string, string> | null>((resolve) =>
        setChoice({
          resolve,
          rows: ambiguous.map((row) => ({
            key: row.id,
            name: row.fullName,
            defaultId:
              eligibleOf(row).find((application) => application.applicationId === row.applicationId)
                ?.applicationId ?? eligibleOf(row)[0]!.applicationId,
            options: eligibleOf(row).map((application) => ({
              id: application.applicationId,
              label: tChoice("option", {
                job: application.jobTitle,
                stage: application.stageName
                  ? stageLabel(application.stageName)
                  : statusLabel(application.status),
              }),
            })),
          })),
        }),
      );
      if (!answer) return null;
      chosen = answer;
    }
    return targetRows.flatMap((row) => {
      const options = eligibleOf(row);
      if (options.length === 0) return [];
      const applicationId =
        chosen.get(row.id) ??
        (options.find((item) => item.applicationId === row.applicationId) ?? options[0]!)
          .applicationId;
      const option = options.find((item) => item.applicationId === applicationId);
      return {
        applicationId,
        candidateName: row.fullName,
        avatarUrl: row.avatarUrl,
        jobTitle: option?.jobTitle ?? row.role,
      };
    });
  }

  /**
   * Hire, reject or reactivate: one path for the row menu and the bulk bar, so
   * both pick the application explicitly, confirm the same way, and send
   * rejections through the reason + email dialog.
   */
  async function decide(
    targetRows: CandidateRow[],
    next: "hired" | "rejected" | "active" | "hiredWithoutOffer",
  ) {
    const withApplication = targetRows.filter((row) => row.applicationId);
    if (withApplication.length === 0) {
      toast.error(targetRows.length > 1 ? tx("noApplicationSelected") : tx("noApplicationForCandidate"));
      return;
    }
    // Each action targets only the applications its step gate allows.
    const targets = await resolveTargets(withApplication, ROW_ACTION_ELIGIBLE[next]);
    if (!targets || targets.length === 0) return;

    if (next === "hiredWithoutOffer") {
      const [target] = targets;
      if (target) {
        setHireWithoutOffer({
          applicationId: target.applicationId,
          candidateName: target.candidateName,
          avatarUrl: target.avatarUrl,
          jobTitle: target.jobTitle,
        });
      }
      return;
    }

    // Every reject, one candidate or many, asks for a reason and an email
    // decision in RejectDialog.
    if (next === "rejected") {
      setRejectFromBulk(targetRows.length > 1);
      setRejectTargets(targets);
      setRejectOpen(true);
      return;
    }
    const single = targets.length === 1 ? targets[0] : null;
    if (
      !(await confirm(
        decisionConfirmCopy(
          tConfirm,
          next,
          targets.length,
          single ? { name: single.candidateName, job: single.jobTitle } : undefined,
        ),
      ))
    ) {
      return;
    }
    startTransition(async () => {
      const result = await bulkUpdateCandidateStatusAction({
        applicationIds: targets.map((target) => target.applicationId),
        status: next,
      });
      if (result.success) {
        const message = single
          ? tx("updated", { name: single.candidateName })
          : tx("bulkUpdated", { count: targets.length });
        if (result.emailWarning) {
          toast.warning(tx("withWarning", { message, warning: result.emailWarning }));
        } else {
          toast.success(message);
        }
        if (targetRows.length > 1) selection.clear();
        router.refresh();
      } else {
        toast.error(result.error ?? tx("couldNotUpdateCandidates"));
      }
    });
  }

  const selectedRows = rows.filter((row) => selected.has(row.id));
  const runBulk = (next: "hired" | "rejected" | "active") => decide(selectedRows, next);
  const runRowStatus = (row: CandidateRow, next: RowAction) => decide([row], next);
  // Bulk actions run only when every selected row has an application they apply to.
  const bulkAllow = (action: RowAction) =>
    selectedRows.length > 0 &&
    selectedRows.every((row) => row.applications.some(ROW_ACTION_ELIGIBLE[action]));

  async function runDelete(row: CandidateRow) {
    if (
      !(await confirm({
        tone: "destructive",
        title: tx("moveToTrashTitle", { name: row.fullName }),
        description: tx("trashDescription"),
        confirmLabel: tx("moveToTrash"),
      }))
    ) {
      return;
    }
    startTransition(async () => {
      const result = await trashCandidateAction(row.id);
      if (result.success) {
        toast.success(tx("movedToTrash", { name: row.fullName }));
        router.refresh();
      } else {
        toast.error(result.error ?? tx("couldNotDeleteCandidate"));
      }
    });
  }

  function runTogglePool(row: CandidateRow) {
    startTransition(async () => {
      const result = row.inPool
        ? await removeFromPoolAction({ candidateId: row.id })
        : await addToPoolAction({ candidateId: row.id, source: "sourced" });
      if (result.success) {
        toast.success(
          row.inPool
            ? tx("removedFromPool", { name: row.fullName })
            : tx("addedToPool", { name: row.fullName }),
        );
        router.refresh();
      } else {
        toast.error(
          result.error ??
            (row.inPool
              ? tx("couldNotRemoveFromPool")
              : tx("couldNotAddToPool")),
        );
        router.refresh();
      }
    });
  }

  async function runBulkDelete() {
    const ids = selectedRows.map((row) => row.id);
    if (ids.length === 0) return;
    if (
      !(await confirm({
        tone: "destructive",
        title: tx("bulkTrashTitle", { count: ids.length }),
        description: tx("trashDescription"),
        confirmLabel: tx("bulkMoveToTrash", { count: ids.length }),
      }))
    ) {
      return;
    }
    startTransition(async () => {
      const result = await bulkTrashCandidatesAction(ids);
      if (result.success) {
        const count = result.count ?? ids.length;
        if (result.skipped) {
          toast.warning(tx("bulkMovedToTrashSkipped", { count, skipped: result.skipped }));
        } else {
          toast.success(tx("bulkMovedToTrash", { count }));
        }
        selection.clear();
        router.refresh();
      } else {
        toast.error(result.error ?? tx("couldNotDeleteCandidates"));
      }
    });
  }

  const selectedCount = selectedRows.length;
  const everyMatch = selection.allMatching;
  /** Past what one request takes (or every match), the action runs in the background. */
  const background = (limit: number) => everyMatch || selectedCount > limit;

  function openBulk(action: BulkActionKind) {
    setBulkRequest({
      action,
      selection: everyMatch
        ? { kind: "directory", search }
        : APPLICATION_ACTIONS.has(action)
          ? { kind: "ids", applicationIds: selectedRows.flatMap((row) => row.applicationId ?? []) }
          : { kind: "ids", candidateIds: selectedRows.map((row) => row.id) },
    });
  }

  function exportCsv() {
    if (selectedCount > 0 && !everyMatch) {
      downloadCsv(`candidates-${new Date().toISOString().slice(0, 10)}.csv`, [
        [t("fullName"), t("email"), t("phone"), t("location"), t("role"), t("department"), t("stage"), t("status"), t("source"), t("tags"), t("appliedAt")],
        ...selectedRows.map(candidateToCsvRow),
      ]);
      return;
    }

    startTransition(async () => {
      const result = await exportCandidateDirectoryAction({ search });
      if (!result.success) {
        toast.error(result.error ?? tx("couldNotExportCandidates"));
        return;
      }
      const blob = new Blob([UTF8_BOM + result.csv], { type: "text/csv;charset=utf-8;" });
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = `candidates-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(objectUrl);
      toast.success(tx("exported", { count: result.count }));
    });
  }

  const identity = (row: CandidateRow) => (
    <Link
      href={profileHref(row) as Route}
      className="group/name flex min-w-0 max-w-[360px] items-center gap-3 rounded-md py-2 outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
    >
      <UserAvatar
        name={row.fullName}
        src={row.avatarUrl}
        fallbackSrcs={row.avatarFallbackSrcs}
        size="lg"
      />
      <div className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <p className="truncate text-[14.5px] font-medium text-near-ink group-hover/name:underline max-lg:whitespace-normal max-lg:[overflow-wrap:anywhere]">
            {row.fullName}
          </p>
          {row.inPool ? (
            <StatusPill tone="warning" size="sm" icon={BookmarkSimpleIcon}>
              {t("inPool")}
            </StatusPill>
          ) : null}
          {row.isReferred ? <ReferralBadge featured={row.isFeaturedReferral} /> : null}
          {row.hasOpenPrivacyRequest ? (
            <span title={t("pendingPrivacyRequest")}>
              <StatusPill tone="warning" size="sm" icon={ShieldAlert}>
                {t("privacyRequest")}
              </StatusPill>
            </span>
          ) : null}
        </div>
        <p className="truncate text-[13px] text-soft-ink max-lg:whitespace-normal max-lg:[overflow-wrap:anywhere]">
          {[row.role, row.location].filter(Boolean).join(" · ") || row.email}
        </p>
        {row.tags.length > 0 ? (
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
            {row.tags.slice(0, 3).map((label) => (
              <span key={label} className="rounded-full bg-card-inset px-2 py-0.5 font-medium text-soft-ink">
                {label}
              </span>
            ))}
            {row.tags.length > 3 ? <span className="text-soft-ink">+{row.tags.length - 3}</span> : null}
          </div>
        ) : null}
      </div>
    </Link>
  );

  const rowActions = (row: CandidateRow) => (
    <RowActions
      row={row}
      disabled={isPending}
      onView={() => router.push(profileHref(row) as Route)}
      onStatus={(next) => runRowStatus(row, next)}
      onDelete={() => runDelete(row)}
      canReject={canReject}
      canDelete={canDelete}
      onFollowUp={followUpApplication(row) ? () => setFollowUp(row) : undefined}
      onTogglePool={() => runTogglePool(row)}
    />
  );

  const none = <span className="text-quiet-mist">{t("none")}</span>;
  const columns: Column<CandidateRow>[] = [
    { id: "candidate", header: t("candidate"), cell: identity, sortKey: "name" },
    {
      id: "department",
      header: t("department"),
      priority: "md",
      cell: (row) => row.department ?? none,
    },
    {
      id: "stage",
      header: t("stage"),
      priority: "md",
      cell: (row) => (
        <>
          {row.stage ? (
            <>
              <p className="text-[13px] font-medium text-near-ink">{stageLabel(row.stage)}</p>
              <PipelineSpine current={row.stage} className="mt-1.5 max-w-40" />
            </>
          ) : (
            <span className="text-[13px] text-quiet-mist">{t("noApplication")}</span>
          )}
          {row.overSla ? (
            <p className="mt-1 text-[12px] font-medium text-warning-clay">{tOwnership("overSla")}</p>
          ) : null}
        </>
      ),
    },
    {
      id: "owner",
      header: tOwner("ownerColumn"),
      priority: "xl",
      cell: (row) => row.ownerName ?? <span className="text-quiet-mist">{tOwner("noOwner")}</span>,
    },
    {
      id: "applied",
      header: t("applied"),
      sortKey: "applied",
      priority: "lg",
      cell: (row) => (
        <span className="whitespace-nowrap text-[13px] text-soft-ink">{row.appliedLabel ?? none}</span>
      ),
    },
    {
      id: "status",
      header: t("status"),
      cell: (row) => (row.status ? <ApplicationStatusBadge status={row.status} /> : none),
    },
    {
      id: "actions",
      header: <span className="sr-only">{t("actions")}</span>,
      align: "end",
      cell: rowActions,
    },
  ];

  const totalCount = total?.value ?? rows.length;
  // The sort is chosen in the filter bar; the headers only announce it.
  const columnSort: Sort | undefined =
    sortKey === "modified"
      ? undefined
      : sortKey === "name"
        ? { key: "name", dir: "asc" }
        : { key: "applied", dir: sortKey === "oldest" ? "asc" : "desc" };
  /** How many people "Export" takes: every match is read again on the server. */
  const exportCount = !everyMatch ? selectedCount : total?.capped ? 0 : selection.count;
  return (
    <>
      <BulkRuns startedId={bulkStarted} />
      <DataTableCard>
        <div
          onKeyDown={(event) => {
            const index = (event.target as HTMLElement).closest("[data-row-index]")?.getAttribute("data-row-index");
            const row = index == null ? undefined : rows[Number(index)];
            if (row && followUpApplication(row)) onFollowUpKey(event, () => setFollowUp(row));
          }}
        >
        <Filters
          search={{ key: "q", label: t("searchLabel"), placeholder: t("searchPlaceholder"), debounceMs: 350 }}
          filters={filterDefs}
          values={url.values}
          onChange={url.set}
          onClear={url.clear}
          onOpen={load}
          end={
            <>
              <FilterChip
                label={t("sort")}
                value={sortKey}
                onChange={(value) => url.set("sort", value === "recent" ? null : value)}
                options={["recent", "oldest", "modified", "name"]}
                labelMap={{
                  recent: t("mostRecent"),
                  oldest: t("oldest"),
                  modified: t("lastModified"),
                  name: t("nameAZ"),
                }}
                allValue="recent"
              />
              {url.activeCount > 0 && rows.length > 0 ? (
                <Button asChild variant="soft" className="h-8 rounded-full">
                  <Link href={reviewSessionHref({ kind: "filter", search }) as Route}>{tReview("start")}</Link>
                </Button>
              ) : null}
              {canExport ? (
                <Button variant="soft" className="h-8 rounded-full" onClick={exportCsv} disabled={isPending}>
                  <Download className="size-4" />
                  {exportCount > 0 ? t("exportSelected", { count: exportCount }) : t("exportCsv")}
                </Button>
              ) : null}
            </>
          }
        />

        <div className="flex min-h-11 items-center border-t border-hairline px-4 py-2.5 text-small text-soft-ink">
          <p aria-live="polite" className="tabular-nums">
            {total?.capped
              ? tFilter("totalCapped", { total: new Intl.NumberFormat(locale).format(totalCount) })
              : tFilter("total", { count: totalCount })}
          </p>
        </div>

        <DataTable
          label={t("candidate")}
          rows={rows}
          rowId={(row) => row.id}
          rowLabel={(row) => row.fullName}
          columns={columns}
          sort={columnSort}
          selection={selection}
          loading={url.pending || list.loading}
          loadMore={{ hasMore: list.hasMore, loading: list.loading, onLoadMore: list.loadMore }}
          renderMobileRow={(row) => (
            <div className="flex min-w-0 items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                {identity(row)}
                <p className="flex flex-wrap items-center gap-2 pb-2 text-[13px] text-soft-ink">
                  {row.status ? <ApplicationStatusBadge status={row.status} /> : null}
                  {row.stage ? <span>{stageLabel(row.stage)}</span> : null}
                  {row.overSla ? (
                    <span className="font-medium text-warning-clay">{tOwnership("overSla")}</span>
                  ) : null}
                </p>
              </div>
              {rowActions(row)}
            </div>
          )}
          empty={
            url.active.length > 0 ? (
              <EmptyState
                variant="filtered"
                icon={Search}
                title={t("noMatches")}
                description={lastLabel ? tFilter("tryRemoving", { filter: lastLabel }) : t("noMatchesDescription")}
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    {lastLabel ? (
                      <Button size="sm" onClick={removeLast}>
                        {tFilter("remove", { filter: lastLabel })}
                      </Button>
                    ) : null}
                    <Button variant="outline" size="sm" onClick={url.clear}>
                      {t("clearFilters")}
                    </Button>
                  </div>
                }
              />
            ) : (
              <EmptyState
                icon={Users}
                title={t("emptyTitle")}
                description={t("emptyDescription")}
                className="rounded-none border-0 bg-transparent"
              />
            )
          }
        />
        </div>
      </DataTableCard>

      {followUp ? (
        <FollowUpDialog
          open
          onOpenChange={(open) => {
            if (!open) setFollowUp(null);
          }}
          name={followUp.fullName}
          target={{
            candidateId: followUp.id,
            applicationId: followUp.applicationId,
            jobId: null,
            jobTitle: followUp.role,
          }}
        />
      ) : null}

      <BulkActionBar count={selectedCount} onClear={selection.clear} selectAll={selection.selectAll}>
        <BulkAction
          disabled={isPending}
          onClick={() => (background(MAX_BULK_EMAIL) ? openBulk("email") : setBulkEmailOpen(true))}
        >
          <Mail />
          {t("email")}
        </BulkAction>
        {everyMatch ? null : (
          <>
            {canAskFeedback ? (
              <BulkAction disabled={isPending} onClick={() => setAsking(selectedRows.flatMap((row) => row.applicationId ?? []))}>
                <MessageSquare />
                {tFeedback("ask")}
              </BulkAction>
            ) : null}
            <BulkAction
              disabled={isPending}
              onClick={() => void copyReviewLink(selectedRows.flatMap((row) => row.applicationId ?? []))}
            >
              <Link2 />
              {tFeedback("copyLink")}
            </BulkAction>
          </>
        )}
        {canAssignOwner ? (
          <>
            <BulkAction
              disabled={isPending}
              onClick={() => (background(MAX_OWNER_BULK) ? openBulk("owner") : setOwnerOpen(true))}
            >
              <UserPlus />
              {tOwner("bulkAction")}
            </BulkAction>
            <BulkAction disabled={isPending} onClick={() => openBulk("tag")}>
              <Tag />
              {tBulk("tag")}
            </BulkAction>
            <BulkAction disabled={isPending} onClick={() => openBulk("pool")}>
              <Archive />
              {tBulk("pool")}
            </BulkAction>
          </>
        ) : null}
        {everyMatch ? null : (
          <WithGateReason
            reason={bulkAllow("hired") ? null : "needsAcceptedOffer"}
            message={tGate("bulkHireNeedsOffers")}
          >
            <BulkAction disabled={isPending || !bulkAllow("hired")} onClick={() => runBulk("hired")}>
              <CheckCircle2 />
              {t("markHired")}
            </BulkAction>
          </WithGateReason>
        )}
        {canMove && background(MAX_BULK_APPLICATIONS) ? (
          <BulkAction disabled={isPending} onClick={() => openBulk("move")}>
            <ArrowRightLeft />
            {tBulk("move")}
          </BulkAction>
        ) : null}
        {canReject ? (
          background(MAX_BULK_APPLICATIONS) ? (
            <BulkAction disabled={isPending} onClick={() => openBulk("reject")}>
              <XCircle />
              {t("reject")}
            </BulkAction>
          ) : (
            <WithGateReason
              reason={bulkAllow("rejected") ? null : "applicationClosed"}
              message={tGate("bulkSomeClosed")}
            >
              <BulkAction
                disabled={isPending || !bulkAllow("rejected")}
                onClick={() => runBulk("rejected")}
              >
                <XCircle />
                {t("reject")}
              </BulkAction>
            </WithGateReason>
          )
        ) : null}
        {!everyMatch && bulkAllow("active") ? (
          <BulkAction disabled={isPending} onClick={() => runBulk("active")}>
            <RotateCcw />
            {t("reactivate")}
          </BulkAction>
        ) : null}
        {canDelete && !everyMatch ? (
          <BulkAction danger disabled={isPending} onClick={runBulkDelete}>
            <Trash2 />
            {t("delete")}
          </BulkAction>
        ) : null}
      </BulkActionBar>

      <BulkFeedbackDialog applicationIds={asking} onClose={() => setAsking(null)} />
      <BulkDialog
        request={bulkRequest}
        onClose={() => setBulkRequest(null)}
        onStarted={(id) => {
          setBulkStarted(id);
          selection.clear();
        }}
      />

      <AssignOwnerDialog
        open={ownerOpen}
        onOpenChange={setOwnerOpen}
        applicationIds={selectedRows.flatMap((row) => row.applicationId ?? [])}
        subject={tOwner("bulkSubject", {
          count: selectedRows.filter((row) => row.applicationId).length,
        })}
        onDone={selection.clear}
      />

      <BulkEmailDrawer
        open={bulkEmailOpen}
        onOpenChange={setBulkEmailOpen}
        candidateIds={selectedRows.map((row) => row.id)}
        templates={emailTemplates}
        onSent={selection.clear}
      />

      <ApplicationChoiceDialog
        rows={choice?.rows ?? null}
        onConfirm={(chosen) => {
          choice?.resolve(chosen);
          setChoice(null);
        }}
        onCancel={() => {
          choice?.resolve(null);
          setChoice(null);
        }}
      />

      <RejectDialog
        open={rejectOpen}
        onOpenChange={setRejectOpen}
        targets={rejectTargets}
        onRejected={() => {
          if (rejectFromBulk) selection.clear();
        }}
      />

      <HireWithoutOfferDialog
        open={hireWithoutOffer !== null}
        onOpenChange={(open) => {
          if (!open) setHireWithoutOffer(null);
        }}
        target={hireWithoutOffer}
        onHired={() => router.refresh()}
      />
    </>
  );
}

function RowActions({
  row,
  disabled,
  onView,
  onStatus,
  onDelete,
  canReject,
  canDelete,
  onTogglePool,
  onFollowUp,
}: {
  onFollowUp?: () => void;
  canReject: boolean;
  canDelete: boolean;
  row: CandidateRow;
  disabled: boolean;
  onView: () => void;
  onStatus: (next: RowAction) => void;
  onDelete: () => void;
  onTogglePool: () => void;
}) {
  const t = useTranslations("candidates.table");
  const tGate = useTranslations("features.applications.gating");
  const tFollowUp = useTranslations("features.followUps");
  // Only what the row's applications allow now (hired rows: no reject or reopen).
  const allows = (action: RowAction) => row.applications.some(ROW_ACTION_ELIGIBLE[action]);
  const decisions = (["hired", "hiredWithoutOffer", "rejected", "active"] as const).filter(
    (action) => allows(action) && (action !== "rejected" || canReject),
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-8 text-soft-ink"
          aria-label={t("actionsFor", { name: row.fullName })}
          disabled={disabled}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onView}>
          <User className="size-4" />
          {t("viewProfile")}
        </DropdownMenuItem>
        {onFollowUp ? (
          <DropdownMenuItem onSelect={onFollowUp}>
            <ClipboardPlus className="size-4" />
            {tFollowUp("menu")}
            <DropdownMenuShortcut aria-hidden>F</DropdownMenuShortcut>
          </DropdownMenuItem>
        ) : null}
        {decisions.length > 0 ? <DropdownMenuSeparator /> : null}
        {allows("hired") ? (
          <DropdownMenuItem onSelect={() => onStatus("hired")}>
            <CheckCircle2 className="size-4 text-primary" />
            {t("markHired")}
          </DropdownMenuItem>
        ) : null}
        {allows("hiredWithoutOffer") ? (
          <DropdownMenuItem onSelect={() => onStatus("hiredWithoutOffer")}>
            <CheckCircle2 className="size-4 text-primary" />
            {tGate("hireWithoutOffer")}
          </DropdownMenuItem>
        ) : null}
        {canReject && allows("rejected") ? (
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => onStatus("rejected")}
          >
            <XCircle className="size-4" />
            {t("reject")}
          </DropdownMenuItem>
        ) : null}
        {allows("active") ? (
          <DropdownMenuItem onSelect={() => onStatus("active")}>
            <RotateCcw className="size-4" />
            {t("reactivate")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onTogglePool}>
          <BookmarkSimpleIcon
            className={cn("size-4", row.inPool && "fill-current")}
          />
          {row.inPool ? t("removeFromPool") : t("addToPool")}
        </DropdownMenuItem>
        {canDelete ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={onDelete}>
              <Trash2 className="size-4" />
              {t("delete")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
