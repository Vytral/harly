"use client";

import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { Route } from "next";
import {
  CheckCircle2,
  Download,
  Mail,
  MoreHorizontal,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  User,
  UserPlus,
  Users,
  XCircle,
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
import { directorySearchParams } from "@/features/candidates/directory-url";
import { decisionConfirmCopy } from "@/features/pipeline/confirmation";
import { useApplicationStatusLabel, useStageLabel } from "@/features/pipeline/use-labels";
import {
  ApplicationChoiceDialog,
  type ApplicationChoiceRow,
} from "@/features/candidates/ApplicationChoiceDialog";
import { toSafeCsv } from "@/lib/csv";
import { candidateHref, directoryOrigin } from "@/features/candidates/origin";
import { BulkEmailDrawer } from "@/features/candidates/BulkEmailDrawer";
import {
  RejectDialog,
  type RejectTarget,
} from "@/features/rejection-reasons/RejectDialog";
import type { EmailTemplateOption } from "@/features/candidates/EmailDrawer";
import type {
  ImportJobOption,
  ImportSource,
} from "@/features/candidates/import/ImportCandidatesDrawer";
import { ReferralBadge } from "@/features/candidates/referrals/ReferralBadge";
import type { WorkspaceMemberOption } from "@/features/jobs/hiring-team-data";
import { ApplicationStatusBadge } from "@/components/ui/StatusBadge";
import { PipelineSpine } from "@/components/ui/PipelineSpine";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusPill } from "@/components/ui/status-pill";
import { FILTER_ALL } from "@/components/ui/FilterPill";
import {
  BulkAction,
  BulkActionBar,
  DirectoryCard,
  FilterBar,
  FilterChip,
  FilterCountButton,
  SearchPill,
  TotalLine,
  dirTable,
  dirTd,
  dirTh,
  dirTr,
} from "@/features/candidates/directory-chrome";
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

const SEARCH_DEBOUNCE_MS = 350;

type SortKey = "recent" | "oldest" | "modified" | "name";

function uniqueSorted(values: (string | null)[]) {
  return Array.from(
    new Set(values.filter((v): v is string => Boolean(v))),
  ).sort((a, b) => a.localeCompare(b));
}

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

export function CandidatesTable({
  rows,
  pageInfo,
  initialFilters,
  filterOptions,
  emailTemplates = [],
  access,
}: {
  /** What the viewer may do. Omitted means everything (the server still checks). */
  access?: {
    canReject?: boolean;
    canDelete?: boolean;
    canExport?: boolean;
    canAssignOwner?: boolean;
  };
  rows: CandidateRow[];
  pageInfo?: { page: number; pageSize: number; total: number; hasNextPage: boolean };
  filterOptions?: {
    departments: string[];
    roles: string[];
    stages: string[];
    sources: string[];
    tags: string[];
  };
  initialFilters?: {
    query: string;
    dept: string;
    role: string;
    stage: string;
    status: string;
    source: string;
    tag: string;
    /** `1` when "My candidates" is on. */
    mine: string;
    /** `1` when "No movement" is on. */
    stalled: string;
    sort: string;
  };
  emailTemplates?: EmailTemplateOption[];
  /** Rendered by the page title row now; accepted for call-site compatibility. */
  importJobs?: ImportJobOption[];
  initialImportSource?: ImportSource;
  manualCandidate?: {
    workspaceId: string;
    members: WorkspaceMemberOption[];
    currentUserId: string;
  };
}) {
  const t = useTranslations("candidates.table");
  const tConfirm = useTranslations("labels.pipeline.confirmation");
  const tx = useTranslations("features.candidates.candidatesTable");
  const tChoice = useTranslations("features.candidates.applicationFocus");
  const stageLabel = useStageLabel();
  const statusLabel = useApplicationStatusLabel();
  const router = useRouter();
  const canReject = access?.canReject !== false;
  const canDelete = access?.canDelete !== false;
  const canExport = access?.canExport !== false;
  const canAssignOwner = access?.canAssignOwner !== false;
  const tOwner = useTranslations("features.candidates.ownership");
  const tOwnership = useTranslations("features.pipeline.ownershipFilters");
  const [ownerOpen, setOwnerOpen] = useState(false);
  const mineOn = initialFilters?.mine === "1";
  const stalledOn = initialFilters?.stalled === "1";
  const [query, setQuery] = useState(initialFilters?.query ?? "");
  const [sortKey, setSortKey] = useState<SortKey>((initialFilters?.sort as SortKey) ?? "recent");
  const [dept, setDept] = useState(initialFilters?.dept ?? FILTER_ALL);
  const [role, setRole] = useState(initialFilters?.role ?? FILTER_ALL);
  const [stage, setStage] = useState(initialFilters?.stage ?? FILTER_ALL);
  const [status, setStatus] = useState(initialFilters?.status ?? FILTER_ALL);
  const [source, setSource] = useState(initialFilters?.source ?? FILTER_ALL);
  const [tag, setTag] = useState(initialFilters?.tag ?? FILTER_ALL);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // The table stays mounted between pages, but a selection belongs to the page
  // it was made on, however that page was left: buttons, a search or Back.
  const currentPage = pageInfo?.page ?? 1;
  const [selectionPage, setSelectionPage] = useState(currentPage);
  if (selectionPage !== currentPage) {
    setSelectionPage(currentPage);
    setSelected(new Set());
  }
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
  // Rows open the candidate with this list's URL filters, so the candidate
  // page's previous / next walk this list and "Back" restores it.
  const origin = useMemo(
    () =>
      directoryOrigin({
        q: initialFilters?.query,
        dept: initialFilters?.dept,
        role: initialFilters?.role,
        stage: initialFilters?.stage,
        status: initialFilters?.status,
        source: initialFilters?.source,
        tag: initialFilters?.tag,
        mine: initialFilters?.mine,
        stalled: initialFilters?.stalled,
        sort: initialFilters?.sort,
      }),
    [initialFilters],
  );

  // Text queries already sent to the server, so their results coming back are
  // told apart from a query that changed elsewhere (Back, a saved view).
  const sentQueries = useRef(new Set<string>());
  const currentQuery = useRef(initialFilters?.query.trim() ?? "");

  function navigateWithFilter(key: string, value: string) {
    const search = directorySearchParams(window.location.search, {
      key,
      value,
      query,
    });
    const nextQuery = query.trim();
    if (nextQuery !== currentQuery.current) {
      currentQuery.current = nextQuery;
      sentQueries.current.add(nextQuery);
    }
    const href = `/dashboard/candidates${search ? `?${search}` : ""}` as Route;
    // Typing refines one search; it should not add a history entry per pause.
    if (key === "q") router.replace(href, { scroll: false });
    else router.push(href);
  }

  // Search the whole directory shortly after typing stops: only one page of
  // candidates is loaded here, so matching it alone would hide the rest.
  const submitQuery = useEffectEvent(() => navigateWithFilter("q", query.trim()));
  useEffect(() => {
    if (query.trim() === currentQuery.current) return;
    const timer = setTimeout(() => submitQuery(), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const serverQuery = initialFilters?.query ?? "";
  const adoptServerQuery = useEffectEvent((next: string) => {
    if (sentQueries.current.delete(next.trim())) return;
    currentQuery.current = next.trim();
    setQuery(next);
  });
  useEffect(() => adoptServerQuery(serverQuery), [serverQuery]);

  const departments = useMemo(
    () => filterOptions?.departments ?? uniqueSorted(rows.map((r) => r.department)),
    [filterOptions?.departments, rows],
  );
  const roles = useMemo(() => filterOptions?.roles ?? uniqueSorted(rows.map((r) => r.role)), [filterOptions?.roles, rows]);
  const stages = useMemo(() => filterOptions?.stages ?? uniqueSorted(rows.map((r) => r.stage)), [filterOptions?.stages, rows]);
  const sources = useMemo(
    () => filterOptions?.sources ?? uniqueSorted(rows.map((r) => r.source)),
    [filterOptions?.sources, rows],
  );
  const tagOptions = useMemo(
    () => filterOptions?.tags ?? uniqueSorted(rows.flatMap((r) => r.tags)),
    [filterOptions?.tags, rows],
  );

  const filtered = useMemo(() => {
    // The text query is matched by the server only: it also covers fields and
    // applications a row does not carry.
    const base = rows.filter((r) => {
      if (dept !== FILTER_ALL && r.department !== dept) return false;
      if (role !== FILTER_ALL && r.role !== role) return false;
      if (stage !== FILTER_ALL && r.stage !== stage) return false;
      if (status !== FILTER_ALL && r.status !== status) return false;
      if (source !== FILTER_ALL && r.source !== source) return false;
      if (tag !== FILTER_ALL && !r.tags.includes(tag)) return false;
      return true;
    });

    return [...base].sort((a, b) => {
      if (sortKey === "name") return a.fullName.localeCompare(b.fullName);
      if (sortKey === "modified") return b.updatedAt - a.updatedAt;
      if (sortKey === "oldest") return (a.appliedAt ?? 0) - (b.appliedAt ?? 0);
      // "recent" , whichever happened last wins: new application OR last modified
      const aRecent = Math.max(a.appliedAt ?? 0, a.updatedAt);
      const bRecent = Math.max(b.appliedAt ?? 0, b.updatedAt);
      return bRecent - aRecent;
    });
  }, [rows, dept, role, stage, status, source, tag, sortKey]);

  // With a job, stage, status or source filter a row stands for the matching
  // application, so its profile opens on that one.
  const applicationFilterActive =
    mineOn || stalledOn || [dept, role, stage, status, source].some((value) => value !== FILTER_ALL);
  const profileHref = (row: CandidateRow) =>
    candidateHref(row.id, origin, applicationFilterActive ? row.applicationId : null);

  const filtersActive =
    dept !== FILTER_ALL ||
    role !== FILTER_ALL ||
    stage !== FILTER_ALL ||
    status !== FILTER_ALL ||
    source !== FILTER_ALL ||
    tag !== FILTER_ALL ||
    mineOn ||
    stalledOn ||
    query.trim() !== "";

  function clearFilters() {
    if (currentQuery.current !== "") sentQueries.current.add("");
    currentQuery.current = "";
    setQuery("");
    setDept(FILTER_ALL);
    setRole(FILTER_ALL);
    setStage(FILTER_ALL);
    setStatus(FILTER_ALL);
    setSource(FILTER_ALL);
    setTag(FILTER_ALL);
    router.push("/dashboard/candidates");
  }

  const allVisibleSelected =
    filtered.length > 0 && filtered.every((r) => selected.has(r.id));

  function toggleAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) filtered.forEach((r) => next.delete(r.id));
      else filtered.forEach((r) => next.add(r.id));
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
        if (targetRows.length > 1) setSelected(new Set());
        router.refresh();
      } else {
        toast.error(result.error ?? tx("couldNotUpdateCandidates"));
      }
    });
  }

  const runBulk = (next: "hired" | "rejected" | "active") =>
    decide(filtered.filter((r) => selected.has(r.id)), next);
  const runRowStatus = (row: CandidateRow, next: RowAction) => decide([row], next);
  // Bulk actions run only when every selected row has an application they apply to.
  const selectedRows = filtered.filter((row) => selected.has(row.id));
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
        setSelected((prev) => {
          const next = new Set(prev);
          next.delete(row.id);
          return next;
        });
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
    const ids = filtered.filter((r) => selected.has(r.id)).map((r) => r.id);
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
        setSelected(new Set());
        router.refresh();
      } else {
        toast.error(result.error ?? tx("couldNotDeleteCandidates"));
      }
    });
  }

  const selectedCount = filtered.filter((r) => selected.has(r.id)).length;

  function exportCsv() {
    const exportRows = filtered.filter((r) => selected.has(r.id));
    if (selectedCount > 0 && exportRows.length === 0) {
      toast.error(tx("noCandidatesToExport"));
      return;
    }
    if (selectedCount > 0) {
      downloadCsv(`candidates-${new Date().toISOString().slice(0, 10)}.csv`, [
        [t("fullName"), t("email"), t("phone"), t("location"), t("role"), t("department"), t("stage"), t("status"), t("source"), t("tags"), t("appliedAt")],
        ...exportRows.map(candidateToCsvRow),
      ]);
      return;
    }

    startTransition(async () => {
      const exportStatus =
        status === "active" ||
        status === "hired" ||
        status === "rejected" ||
        status === "withdrawn"
          ? status
          : undefined;
      const result = await exportCandidateDirectoryAction({
        query,
        department: dept === FILTER_ALL ? undefined : dept,
        role: role === FILTER_ALL ? undefined : role,
        stage: stage === FILTER_ALL ? undefined : stage,
        status: exportStatus,
        source: source === FILTER_ALL ? undefined : source,
        tag: tag === FILTER_ALL ? undefined : tag,
        mine: mineOn || undefined,
        overSla: stalledOn || undefined,
        sort: sortKey,
      });
      if (!result.success) {
        toast.error(result.error ?? tx("couldNotExportCandidates"));
        return;
      }
      const blob = new Blob([UTF8_BOM + result.csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `candidates-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
      toast.success(tx("exported", { count: result.count }));
    });
  }

  const total = pageInfo?.total ?? filtered.length;
  const activeFilterCount =
    [dept, role, stage, status, source, tag].filter((v) => v !== FILTER_ALL).length +
    (mineOn ? 1 : 0) +
    (stalledOn ? 1 : 0);

  return (
    <>
      <DirectoryCard>
        <FilterBar>
          <SearchPill
            value={query}
            onChange={setQuery}
            onSubmit={() => navigateWithFilter("q", query.trim())}
            placeholder={t("searchPlaceholder")}
            label={t("searchLabel")}
          />
          <FilterCountButton count={activeFilterCount} onClear={clearFilters} />
          <FilterChip
            label={t("department")}
            value={dept}
            onChange={(value) => { setDept(value); navigateWithFilter("dept", value); }}
            options={departments}
          />
          <FilterChip
            label={t("job")}
            value={role}
            onChange={(value) => { setRole(value); navigateWithFilter("role", value); }}
            options={roles}
          />
          <FilterChip
            label={t("stage")}
            value={stage}
            onChange={(value) => { setStage(value); navigateWithFilter("stage", value); }}
            options={stages}
          />
          <FilterChip
            label={t("status")}
            value={status}
            onChange={(value) => { setStatus(value); navigateWithFilter("status", value); }}
            options={["active", "hired", "rejected", "withdrawn"]}
            labelMap={{
              active: t("active"),
              hired: t("hired"),
              rejected: t("rejected"),
              withdrawn: t("withdrawn"),
            }}
          />
          {sources.length > 0 ? (
            <FilterChip
              label={t("source")}
              value={source}
              onChange={(value) => { setSource(value); navigateWithFilter("source", value); }}
              options={sources}
            />
          ) : null}
          {tagOptions.length > 0 ? (
            <FilterChip
              label={t("tag")}
              value={tag}
              onChange={(value) => { setTag(value); navigateWithFilter("tag", value); }}
              options={tagOptions}
            />
          ) : null}
          <button
            type="button"
            aria-pressed={mineOn}
            onClick={() => navigateWithFilter("mine", mineOn ? "" : "1")}
            className={cn(
              "h-9 shrink-0 rounded-full px-3.5 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-near-ink",
              mineOn ? "bg-near-ink text-pure-snow" : "bg-soft-kraft text-soft-ink hover:bg-row-wash hover:text-near-ink",
            )}
          >
            {tOwnership("mine")}
          </button>
          <button
            type="button"
            aria-pressed={stalledOn}
            onClick={() => navigateWithFilter("stalled", stalledOn ? "" : "1")}
            className={cn(
              "h-9 shrink-0 rounded-full px-3.5 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-near-ink",
              stalledOn ? "bg-near-ink text-pure-snow" : "bg-soft-kraft text-soft-ink hover:bg-row-wash hover:text-near-ink",
            )}
          >
            {tOwnership("overSla")}
          </button>
          <FilterChip
            label={t("sort")}
            showValue
            value={sortKey}
            onChange={(v) => { setSortKey(v as SortKey); navigateWithFilter("sort", v); }}
            options={["recent", "oldest", "modified", "name"]}
            labelMap={{
              recent: t("mostRecent"),
              oldest: t("oldest"),
              modified: t("lastModified"),
              name: t("nameAZ"),
            }}
            allValue="recent"
          />
          {canExport ? (
            <Button
              variant="soft"
              className="ml-auto h-9 rounded-full"
              onClick={exportCsv}
              disabled={isPending}
            >
              <Download className="size-4" />
              {selectedCount > 0 ? t("exportSelected", { count: selectedCount }) : t("exportCsv")}
            </Button>
          ) : null}
        </FilterBar>

        <TotalLine
          total={total}
          noun={tx("nounSingular")}
          pluralNoun={tx("nounPlural")}
          trailing={
            pageInfo && (pageInfo.page > 1 || pageInfo.hasNextPage) ? (
              <div className="flex items-center gap-2">
                  <span className="hidden tabular-nums sm:inline">{t("page", { page: pageInfo.page })}</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  disabled={pageInfo.page <= 1 || isPending}
                  onClick={() => navigateWithFilter("page", String(pageInfo.page - 1))}
                >{t("previous")}</Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  disabled={!pageInfo.hasNextPage || isPending}
                  onClick={() => navigateWithFilter("page", String(pageInfo.page + 1))}
                >{t("next")}</Button>
              </div>
            ) : null
          }
        />

        {filtered.length > 0 ? (
          <div className="relative overflow-x-auto">
            <table className={dirTable}>
              <thead>
                <tr>
                  <th scope="col" className={cn(dirTh, "w-12")}>
                    <Checkbox
                      checked={allVisibleSelected}
                      onCheckedChange={toggleAll}
                      aria-label={t("selectAll")}
                    />
                  </th>
                  <th scope="col" className={dirTh}>{t("candidate")}</th>
                  <th scope="col" className={cn(dirTh, "hidden md:table-cell")}>{t("department")}</th>
                  <th scope="col" className={cn(dirTh, "hidden md:table-cell")}>{t("stage")}</th>
                  <th scope="col" className={cn(dirTh, "hidden xl:table-cell")}>{tOwner("ownerColumn")}</th>
                  <th scope="col" className={cn(dirTh, "hidden lg:table-cell")}>{t("applied")}</th>
                  <th scope="col" className={dirTh}>{t("status")}</th>
                  <th scope="col" className={cn(dirTh, "w-14")}>
                    <span className="sr-only">{t("actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const isSelected = selected.has(row.id);
                  return (
                    <tr
                      key={row.id}
                      data-state={isSelected ? "selected" : undefined}
                      className={dirTr}
                    >
                      <td className={dirTd}>
                        <Checkbox
                          checked={isSelected}
                          onCheckedChange={() => toggleOne(row.id)}
                          aria-label={tx("selectCandidate", { name: row.fullName })}
                        />
                      </td>

                      <td className={cn(dirTd, "max-w-[360px] py-2")}>
                        <Link
                          href={profileHref(row) as Route}
                          className="flex min-w-0 items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
                        >
                          <UserAvatar
                            name={row.fullName}
                            src={row.avatarUrl}
                            fallbackSrcs={row.avatarFallbackSrcs}
                            size="lg"
                          />
                          <div className="min-w-0">
                            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                              <p className="truncate text-[14.5px] font-medium text-near-ink group-hover/row:underline">
                                {row.fullName}
                              </p>
                              {row.inPool ? (
                                <StatusPill tone="warning" size="sm" icon={BookmarkSimpleIcon}>
                                  {t("inPool")}
                                </StatusPill>
                              ) : null}
                              {row.isReferred ? (
                                <ReferralBadge featured={row.isFeaturedReferral} />
                              ) : null}
                              {row.hasOpenPrivacyRequest ? (
                                <span title={t("pendingPrivacyRequest") }>
                                  <StatusPill tone="warning" size="sm" icon={ShieldAlert}>
                                    {t("privacyRequest")}
                                  </StatusPill>
                                </span>
                              ) : null}
                            </div>
                            <p className="truncate text-[13px] text-soft-ink">
                              {[row.role, row.location].filter(Boolean).join(" · ") ||
                                row.email}
                            </p>
                            {row.tags.length > 0 ? (
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                                {row.tags.slice(0, 3).map((t) => (
                                  <span
                                    key={t}
                                    className="rounded-full bg-card-inset px-2 py-0.5 font-medium text-soft-ink"
                                  >
                                    {t}
                                  </span>
                                ))}
                                {row.tags.length > 3 ? (
                                  <span className="text-soft-ink">
                                    +{row.tags.length - 3}
                                  </span>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        </Link>
                      </td>

                      <td className={cn(dirTd, "hidden text-near-ink md:table-cell")}>
                        {row.department ?? <span className="text-quiet-mist">{t("none")}</span>}
                      </td>

                      <td className={cn(dirTd, "hidden md:table-cell")}>
                        {row.stage ? (
                          <>
                            <p className="text-[13px] font-medium text-near-ink">
                              {stageLabel(row.stage)}
                            </p>
                            <PipelineSpine
                              current={row.stage}
                              className="mt-1.5 max-w-40"
                            />
                          </>
                        ) : (
                          <span className="text-[13px] text-quiet-mist">
                            {t("noApplication")}
                          </span>
                        )}
                        {row.overSla ? (
                          <p className="mt-1 text-[12px] font-medium text-warning-clay">
                            {tOwnership("overSla")}
                          </p>
                        ) : null}
                      </td>

                      <td className={cn(dirTd, "hidden text-[13px] text-near-ink xl:table-cell")}>
                        {row.ownerName ?? <span className="text-quiet-mist">{tOwner("noOwner")}</span>}
                      </td>

                      <td className={cn(dirTd, "hidden whitespace-nowrap text-[13px] text-soft-ink lg:table-cell")}>
                        {row.appliedLabel ?? <span className="text-quiet-mist">{t("none")}</span>}
                      </td>

                      <td className={dirTd}>
                        {row.status ? (
                          <ApplicationStatusBadge status={row.status} />
                        ) : (
                          <span className="text-quiet-mist">{t("none")}</span>
                        )}
                      </td>

                      <td className={dirTd}>
                        <RowActions
                          row={row}
                          disabled={isPending}
                          onView={() => router.push(profileHref(row) as Route)}
                          onStatus={(next) => runRowStatus(row, next)}
                          onDelete={() => runDelete(row)}
                          canReject={canReject}
                          canDelete={canDelete}
                          onTogglePool={() => runTogglePool(row)}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : filtersActive ? (
          <EmptyState
            variant="filtered"
            icon={Search}
            title={t("noMatches")}
            description={t("noMatchesDescription")}
            action={
              <Button variant="outline" size="sm" onClick={clearFilters}>
                {t("clearFilters")}
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={Users}
            title={t("emptyTitle")}
            description={t("emptyDescription")}
            className="rounded-none border-0 bg-transparent"
          />
        )}
      </DirectoryCard>

      <BulkActionBar count={selectedCount} onClear={() => setSelected(new Set())}>
        <BulkAction disabled={isPending} onClick={() => setBulkEmailOpen(true)}>
          <Mail />
          {t("email")}
        </BulkAction>
        {canAssignOwner ? (
          <BulkAction disabled={isPending} onClick={() => setOwnerOpen(true)}>
            <UserPlus />
            {tOwner("bulkAction")}
          </BulkAction>
        ) : null}
        <WithGateReason
          reason={bulkAllow("hired") ? null : "needsAcceptedOffer"}
          message={tGate("bulkHireNeedsOffers")}
        >
          <BulkAction disabled={isPending || !bulkAllow("hired")} onClick={() => runBulk("hired")}>
            <CheckCircle2 />
            {t("markHired")}
          </BulkAction>
        </WithGateReason>
        {canReject ? (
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
        ) : null}
        {bulkAllow("active") ? (
          <BulkAction disabled={isPending} onClick={() => runBulk("active")}>
            <RotateCcw />
            {t("reactivate")}
          </BulkAction>
        ) : null}
        {canDelete ? (
          <BulkAction danger disabled={isPending} onClick={runBulkDelete}>
            <Trash2 />
            {t("delete")}
          </BulkAction>
        ) : null}
      </BulkActionBar>

      <AssignOwnerDialog
        open={ownerOpen}
        onOpenChange={setOwnerOpen}
        applicationIds={filtered
          .filter((r) => selected.has(r.id) && r.applicationId)
          .map((r) => r.applicationId as string)}
        subject={tOwner("bulkSubject", {
          count: filtered.filter((r) => selected.has(r.id) && r.applicationId).length,
        })}
        onDone={() => setSelected(new Set())}
      />

      <BulkEmailDrawer
        open={bulkEmailOpen}
        onOpenChange={setBulkEmailOpen}
        candidateIds={filtered
          .filter((r) => selected.has(r.id))
          .map((r) => r.id)}
        templates={emailTemplates}
        onSent={() => setSelected(new Set())}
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
          if (rejectFromBulk) setSelected(new Set());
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
}: {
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
