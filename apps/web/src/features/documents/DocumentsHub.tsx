"use client";

import { useLocale, useTranslations } from "next-intl";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { Route } from "next";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  FileText,
  FolderCog,
  LayoutGrid,
  List,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DropOverlay } from "@/components/ui/drop-zone";
import { FilterPill } from "@/components/ui/FilterPill";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/PageHeader";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatTile } from "@/components/ui/stat-tile";
import { StatusPill } from "@/components/ui/status-pill";
import { usePagedRows } from "@/components/ui/use-paged-rows";
import { useUrlFilters } from "@/components/ui/use-url-filters";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { cn } from "@/lib/utils";
import { DocumentsWorkspaceTabs } from "./DocumentsWorkspaceTabs";
import {
  bulkDeleteDocuments,
  bulkSetDocumentCategory,
  bulkSetDocumentStatus,
} from "./actions";
import {
  CategoryDialog,
  UploadDialog,
  formatDate,
  iconForDocument,
  uploadToStorage,
  validateDocumentFile,
} from "./DocumentShared";
import { DocumentTargetPicker } from "./DocumentTargetPicker";
import { GenerateDocumentDialog } from "./GenerateDocumentDialog";
import type { DocumentPage, DocumentSummary, DocumentTarget } from "./list";
import { loadDocumentsPageAction } from "./list-actions";
import {
  DOCUMENT_FILTER_KEYS,
  parseDocumentFilter,
  serializeDocumentFilter,
  type DocumentFilterKey,
  type DocumentSort,
  type HubFocus,
} from "./list-filter";
import {
  DOCUMENT_LIST_GRID,
  SIGNATURE_STATUS_META,
  describeExpiry,
  documentStateMeta,
  documentTypeLabel,
  formatDocumentSize,
  type DocumentLibrary,
  type DocumentListItem,
} from "./shared";
import { useViewerTimeZone } from "@/lib/date-hydration";

type SortKey = "updated" | "name" | "expires";
type SortDir = "asc" | "desc";

const SORT_KEY = ["sort"] as const;

type Translator = ReturnType<typeof useTranslations>;

function sortLabels(t: Translator): Record<string, string> {
  return {
    "updated:desc": t("sortOptions.recentlyUpdated"),
    "updated:asc": t("sortOptions.oldestUpdate"),
    "name:asc": t("sortOptions.nameAsc"),
    "name:desc": t("sortOptions.nameDesc"),
    "expires:asc": t("sortOptions.expiresSoonest"),
  };
}

const TONE_TO_PILL = {
  neutral: "neutral",
  success: "success",
  warning: "warning",
  danger: "danger",
} as const;

function StateCell({ document }: { document: DocumentListItem }) {
  const tLabels = useTranslations("labels.documents");
  const state = documentStateMeta(document, tLabels);
  return (
    <StatusPill size="sm" tone={TONE_TO_PILL[state.tone]}>
      {state.label}
    </StatusPill>
  );
}

function ExpiresCell({ document }: { document: DocumentListItem }) {
  const viewerZone = useViewerTimeZone();
  const t = useTranslations("features.documents.documentsHub");
  const tLabels = useTranslations("labels.documents");
  const locale = useLocale();
  const hint = describeExpiry(document.expiresAt, tLabels);
  if (!document.expiresAt || !hint) return <span className="text-quiet-mist">{t("noDate")}</span>;
  return (
    <span
      className={cn(
        hint.tone === "danger" && document.signatureStatus !== "signed" && "text-danger-rust",
        hint.tone === "warning" && "text-warning-clay",
      )}
      title={hint.days < 0 ? t("passedTitle", { label: hint.label }) : t("expiresTitle", { label: hint.label })}
    >
      {formatDate(document.expiresAt, locale, viewerZone)}
    </span>
  );
}

function OwnerCell({ document }: { document: DocumentListItem }) {
  const t = useTranslations("features.documents.documentsHub");
  return document.ownerId ? (
    <>
      <UserAvatar
        name={document.ownerName ?? t("workspace")}
        src={document.ownerImage}
        size="sm"
        className="size-5 text-[9px]"
      />
      <span className="truncate">{document.ownerName}</span>
    </>
  ) : (
    <span>{t("workspace")}</span>
  );
}

function EmptyState({
  canManage,
  empty,
  filtered,
  onUpload,
  onGenerate,
  onClear,
}: {
  canManage: boolean;
  empty: boolean;
  filtered: boolean;
  onUpload: () => void;
  onGenerate: () => void;
  onClear: () => void;
}) {
  const t = useTranslations("features.documents.documentsHub");
  return (
    <div className="flex min-h-64 flex-col items-center justify-center gap-1.5 px-6 py-14 text-center">
      <span className="mb-3 flex size-12 items-center justify-center rounded-[var(--radius-btn)] bg-lime-wash text-sage-ink">
        <FolderCog className="size-5" />
      </span>
      <p className="text-[15px] font-semibold text-near-ink">
        {empty ? t("emptyLibraryTitle") : t("noMatchesTitle")}
      </p>
      <p className="max-w-sm text-sm leading-6 text-soft-ink">
        {empty
          ? t("emptyLibraryHint")
          : t("noMatchesHint")}
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {empty && canManage ? (
          <>
            <Button size="sm" onClick={onUpload}>
              <Upload className="size-4" />
              {t("uploadFirst")}
            </Button>
            <Button size="sm" variant="outline" onClick={onGenerate}>
              <FileText className="size-4" />
              {t("generateFromTemplate")}
            </Button>
          </>
        ) : null}
        {!empty && filtered ? (
          <Button size="sm" variant="outline" onClick={onClear}>
            {t("clearFilters")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function SortHeader({
  label,
  sortKey,
  active,
  dir,
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  active: boolean;
  dir: SortDir;
  onSort: (key: SortKey) => void;
}) {
  const t = useTranslations("features.documents.documentsHub");
  return (
    <button
      type="button"
      onClick={() => onSort(sortKey)}
      className="inline-flex items-center gap-1 text-left uppercase outline-none hover:text-near-ink focus-visible:text-near-ink"
    >
      {label}
      {active ? dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : null}
      {active ? <span className="sr-only">{dir === "asc" ? t("sortedAscending") : t("sortedDescending")}</span> : null}
    </button>
  );
}

export function DocumentsHub({
  library: data,
  page,
  summary,
  linkedTarget,
  canManageTemplates = false,
}: {
  library: DocumentLibrary;
  /** First page of the documents matching the address. */
  page: DocumentPage;
  summary: DocumentSummary;
  /** The record the address filters to, when the viewer may see it. */
  linkedTarget: DocumentTarget | null;
  canManageTemplates?: boolean;
}) {
  const viewerZone = useViewerTimeZone();
  const router = useRouter();
  const confirm = useConfirm();
  const t = useTranslations("features.documents.documentsHub");
  const tLabels = useTranslations("labels.documents");
  const locale = useLocale();
  const sortLabelMap = sortLabels(t);
  const searchParams = useSearchParams();
  const url = useUrlFilters<DocumentFilterKey>(DOCUMENT_FILTER_KEYS, { preserve: SORT_KEY });
  const filter = parseDocumentFilter(new URLSearchParams(searchParams.toString()));
  const { focus, mine } = filter;
  const category = filter.category ?? "all";
  const signature = filter.signature ?? "all";
  const [sortKey, sortDir] = filter.sort.split(":") as [SortKey, SortDir];
  const list = usePagedRows(page, serializeDocumentFilter(filter), {
    load: loadDocumentsPageAction,
    rowId: (document) => document.id,
    couldNotLoad: t("couldNotLoad"),
  });
  const rows = list.rows;
  // The last "Load more" goes away with the focus on it.
  const listEnd = useRef<HTMLParagraphElement>(null);
  const askedForMore = useRef(false);
  useEffect(() => {
    if (list.hasMore || !askedForMore.current) return;
    askedForMore.current = false;
    if (document.activeElement === document.body) listEnd.current?.focus();
  }, [list.hasMore]);
  const linked = filter.candidateId
    ? { type: "candidate" as const, id: filter.candidateId }
    : filter.jobId
      ? { type: "job" as const, id: filter.jobId }
      : null;
  const linkedName = linked && linkedTarget?.id === linked.id ? linkedTarget.label : null;
  // What is typed shows at once; the address follows after a pause.
  const [typed, setTyped] = useState({ value: filter.q, applied: filter.q });
  if (typed.applied !== filter.q) {
    // Back, forward or "clear filters" changed the address underneath.
    setTyped({ value: typed.value.trim() === filter.q ? typed.value : filter.q, applied: filter.q });
  }
  const setFilter = url.set;
  useEffect(() => {
    const next = typed.value.trim();
    if (next === typed.applied) return;
    const timer = setTimeout(() => setFilter("q", next || null), 350);
    return () => clearTimeout(timer);
  }, [typed, setFilter]);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [view, setView] = useState<"list" | "grid">("list");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pageDragging, setPageDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const dragDepth = useRef(0);

  function setLinked(next: DocumentTarget | null) {
    url.set("candidateId", next?.type === "candidate" ? next.id : null);
    url.set("jobId", next?.type === "job" ? next.id : null);
  }
  function setSort(key: SortKey, dir: SortDir) {
    const next = `${key}:${dir}` as DocumentSort;
    url.set("sort", next === "updated:desc" ? null : next);
  }

  const filtersActive =
    filter.q !== "" || category !== "all" || signature !== "all" || mine || linked !== null || focus !== "active";
  function clearFilters() {
    setTyped({ value: "", applied: filter.q });
    url.clear();
  }

  // Selection acts on what is on screen: the rows loaded so far.
  const filteredIds = rows.map((document) => document.id);
  const selectedDocs = rows.filter((document) => selectedIds.has(document.id));
  const selectedInView = selectedDocs.map((document) => document.id);
  const allInViewSelected = filteredIds.length > 0 && selectedInView.length === filteredIds.length;
  const heldSelected = selectedDocs.filter((document) => document.legalHolds.some((hold) => !hold.releasedAt));
  const archivableIds = selectedDocs
    .filter((document) => !heldSelected.includes(document))
    .map((document) => document.id);

  function toggleSelected(id: string) {
    setSelectedIds((currentIds) => {
      const next = new Set(currentIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleSelectAll() {
    setSelectedIds((currentIds) => {
      if (allInViewSelected) {
        const next = new Set(currentIds);
        for (const id of filteredIds) next.delete(id);
        return next;
      }
      return new Set([...currentIds, ...filteredIds]);
    });
  }
  function clearSelection() {
    setSelectedIds(new Set());
  }
  function onSort(key: SortKey) {
    setSort(key, sortKey === key && sortDir === "asc" ? "desc" : "asc");
  }

  async function uploadFiles(files: File[]) {
    if (!data.canManage || files.length === 0) return;
    const { createDocument } = await import("./actions");
    const valid: File[] = [];
    let rejected = 0;
    for (const file of files) {
      if (validateDocumentFile(file)) rejected += 1;
      else valid.push(file);
    }
    if (valid.length === 0) {
      toast.error(t("toasts.noFilesUploaded"));
      return;
    }
    // Files dropped on a filtered view land where that view is looking.
    const association = linked
      ? { targetType: linked.type, targetId: linked.id }
      : { targetType: "workspace" as const, targetId: null };
    let uploaded = 0;
    setUploadProgress({ done: 0, total: valid.length });
    for (const [index, file] of valid.entries()) {
      try {
        const { key, checksum } = await uploadToStorage(file);
        const result = await createDocument({
          name: file.name.replace(/\.[^.]+$/, "") || file.name,
          originalName: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
          checksum,
          storageKey: key,
          categoryId: category !== "all" ? category : null,
          association,
        });
        if (result.ok) uploaded += 1;
        else rejected += 1;
      } catch {
        rejected += 1;
      }
      setUploadProgress({ done: index + 1, total: valid.length });
    }
    setUploadProgress(null);
    if (uploaded > 0)
      toast.success(
        linkedName
          ? t("toasts.uploadedToLinked", { count: uploaded, name: linkedName })
          : t("toasts.uploadedCount", { count: uploaded }),
      );
    if (rejected > 0) toast.error(t("toasts.rejectedCount", { count: rejected }));
    router.refresh();
  }

  function runBulk(action: () => Promise<{ ok: boolean; error?: string }>, success: string) {
    void (async () => {
      const result = await action();
      if (!result.ok) {
        toast.error(result.error ?? t("toasts.bulkFailed"));
        return;
      }
      toast.success(result.error ?? success);
      clearSelection();
      router.refresh();
    })();
  }

  async function bulkDelete() {
    if (
      !(await confirm({
        tone: "destructive",
        title: t("deleteTitle", { count: selectedInView.length }),
        description: t("deleteDescription"),
        confirmLabel: t("deleteConfirm", { count: selectedInView.length }),
      }))
    )
      return;
    runBulk(() => bulkDeleteDocuments({ documentIds: selectedInView }), t("toasts.documentsDeleted"));
  }

  const inArchive = focus === "archived";
  const tiles: Array<{ key: HubFocus; label: string; tone?: string }> = [
    { key: "active", label: t("tiles.active") },
    { key: "pending", label: t("tiles.awaitingSignature"), tone: "text-warning-clay" },
    { key: "expiring", label: t("tiles.expiring"), tone: "text-warning-clay" },
    { key: "lapsed", label: t("tiles.datePassed"), tone: "text-danger-rust" },
    { key: "archived", label: t("tiles.archived") },
  ];

  return (
    <div
      className="relative space-y-6"
      onDragEnter={(event) => {
        if (!data.canManage) return;
        event.preventDefault();
        dragDepth.current += 1;
        setPageDragging(true);
      }}
      onDragOver={(event) => {
        if (data.canManage) event.preventDefault();
      }}
      onDragLeave={() => {
        if (!data.canManage) return;
        dragDepth.current -= 1;
        if (dragDepth.current <= 0) {
          dragDepth.current = 0;
          setPageDragging(false);
        }
      }}
      onDrop={(event) => {
        if (!data.canManage) return;
        event.preventDefault();
        dragDepth.current = 0;
        setPageDragging(false);
        void uploadFiles(Array.from(event.dataTransfer.files ?? []));
      }}
    >
      <DropOverlay active={pageDragging}>
        {linkedName ? t("dropToLinked", { name: linkedName }) : t("dropToWorkspace")}
      </DropOverlay>
      <DocumentsWorkspaceTabs active="files" canReadDocuments canManageTemplates={canManageTemplates} />
      <PageHeader
        className="duration-500 animate-in fade-in slide-in-from-bottom-1"
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <Button variant="outline" onClick={() => setCategoriesOpen(true)}>
              <FolderCog className="size-4" />
              {t("categories")}
            </Button>
            {data.canManage ? (
              <>
                <Button variant="outline" onClick={() => setGenerateOpen(true)}>
                  <FileText className="size-4" />
                  {t("generateDocument")}
                </Button>
                <Button onClick={() => setUploadOpen(true)} disabled={uploadProgress !== null}>
                  <Upload className="size-4" />
                  {uploadProgress ? t("uploading", { done: uploadProgress.done, total: uploadProgress.total }) : t("uploadDocument")}
                </Button>
              </>
            ) : null}
          </>
        }
      />
      {linked ? (
        <Callout tone="info" className="py-2.5">
          <span className="flex items-center justify-between gap-3">
            <span>
              {t.rich("linkedNotice", {
                name: linkedName ?? (linked.type === "candidate" ? t("thisCandidate") : t("thisJob")),
                b: (chunks) => <strong className="font-medium text-near-ink">{chunks}</strong>,
              })}
            </span>
            <button
              type="button"
              onClick={() => {
                setLinked(null);
              }}
              aria-label={t("clearLinkedFilter")}
              className="rounded-full p-1 text-soft-ink transition-colors hover:bg-soft-kraft hover:text-near-ink"
            >
              <X className="size-3.5" />
            </button>
          </span>
        </Callout>
      ) : null}
      <Card className="grid grid-cols-2 gap-3 p-4 duration-500 animate-in fade-in slide-in-from-bottom-2 sm:grid-cols-3 lg:grid-cols-5">
        {tiles.map((tile) => (
          <button
            key={tile.key}
            type="button"
            aria-pressed={focus === tile.key}
            onClick={() => {
              clearSelection();
              url.set("focus", tile.key === "active" ? null : tile.key);
            }}
            className="rounded-[var(--radius-inner)] text-left outline-none focus-visible:ring-[3px] focus-visible:ring-near-ink/20"
          >
            <StatTile
              className="h-full cursor-pointer hover:bg-soft-kraft data-[selected]:hover:bg-pure-snow"
              label={tile.label}
              selected={focus === tile.key}
              muted={summary.counts[tile.key] === 0}
              value={<span className={tile.tone}>{summary.counts[tile.key]}</span>}
            />
          </button>
        ))}
      </Card>
      <section className="space-y-3 duration-500 animate-in fade-in slide-in-from-bottom-2">
        <div className="flex flex-col gap-2 lg:flex-row lg:flex-wrap">
          <div className="relative min-w-0 flex-1 lg:min-w-64">
            <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-soft-ink" />
            <Input
              value={typed.value}
              maxLength={100}
              onChange={(event) => setTyped({ value: event.target.value, applied: typed.applied })}
              placeholder={t("searchPlaceholder")}
              aria-label={t("searchLabel")}
              className="h-9 rounded-full pl-10"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <FilterPill
              label={t("filters.category")}
              value={category}
              onChange={(value) => url.set("category", value === "all" ? null : value)}
              options={["all", ...data.categories.filter((item) => item.active).map((item) => item.id)]}
              labelMap={{ all: t("filters.all"), ...Object.fromEntries(data.categories.map((item) => [item.id, item.name])) }}
              allValue="all"
            />
            <FilterPill
              label={t("filters.signature")}
              value={signature}
              onChange={(value) => url.set("signature", value === "all" ? null : value)}
              options={["all", ...Object.keys(SIGNATURE_STATUS_META)]}
              labelMap={{ all: t("filters.all"), ...Object.fromEntries(Object.keys(SIGNATURE_STATUS_META).map((key) => [key, tLabels(`signatureStatus.${key}`)])) }}
              allValue="all"
            />
            <FilterPill
              label={t("filters.owner")}
              value={mine ? "mine" : "all"}
              onChange={(value) => url.set("mine", value === "mine" ? "1" : null)}
              options={["all", "mine"]}
              labelMap={{ all: t("filters.anyone"), mine: t("filters.me") }}
              allValue="all"
            />
            <DocumentTargetPicker
              value={linked && linkedName ? { ...linked, label: linkedName } : null}
              onChange={setLinked}
              triggerLabel={t("linkedPicker.label")}
              triggerClassName={cn(
                "inline-flex h-9 items-center gap-1.5 rounded-full border border-transparent bg-soft-kraft px-3.5 text-[13px] outline-none hover:bg-row-wash focus-visible:ring-[3px] focus-visible:ring-near-ink/20",
                linked && "bg-sage-wash",
              )}
              trigger={
                <>
                  <span className="text-soft-ink">{t("filters.linkedTo")}</span>
                  <span className="max-w-32 truncate font-medium text-near-ink">
                    {linkedName ?? (linked ? t("linkedPicker.selected") : t("filters.anyone"))}
                  </span>
                </>
              }
            />
            <FilterPill
              label={t("filters.sort")}
              value={filter.sort}
              onChange={(value) => {
                const [key, dir] = value.split(":") as [SortKey, SortDir];
                setSort(key, dir);
              }}
              options={Object.keys(sortLabelMap)}
              labelMap={sortLabelMap}
              allValue="updated:desc"
            />
            <div className="flex shrink-0 items-center gap-0.5 rounded-full bg-soft-kraft p-1">
              {(["list", "grid"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-label={mode === "list" ? t("listView") : t("gridView")}
                  aria-pressed={view === mode}
                  onClick={() => setView(mode)}
                  className={`flex size-8 items-center justify-center rounded-full transition-colors ${view === mode ? "bg-pure-snow text-near-ink" : "text-soft-ink hover:text-near-ink"}`}
                >
                  {mode === "list" ? <List className="size-4" /> : <LayoutGrid className="size-4" />}
                </button>
              ))}
            </div>
          </div>
        </div>
        <p className="text-xs text-soft-ink" aria-live="polite">
          {t("showingCount", { shown: page.total, total: summary.total })}
          {filtersActive ? (
            <button type="button" onClick={clearFilters} className="ml-2 font-medium text-near-ink underline underline-offset-2">
              {t("clearFilters")}
            </button>
          ) : null}
        </p>
      </section>
      {data.canManage && selectedInView.length > 0 ? (
        <section className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] bg-lime-wash px-4 py-2.5 animate-in fade-in slide-in-from-top-1">
          <span className="text-sm font-medium">
            {t("selectedCount", { count: selectedInView.length })}
            {heldSelected.length > 0 ? (
              <span className="ml-2 font-normal text-soft-ink">
                {t("underLegalHold", { count: heldSelected.length })}
              </span>
            ) : null}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={inArchive || archivableIds.length === 0}
              onClick={() =>
                runBulk(
                  () => bulkSetDocumentStatus({ documentIds: archivableIds, status: "archived" }),
                  heldSelected.length > 0
                    ? t("toasts.archivedSkipped", { archived: archivableIds.length, skipped: heldSelected.length })
                    : t("toasts.documentsArchived"),
                )
              }
            >
              <Archive className="size-4" />
              {heldSelected.length > 0 && archivableIds.length > 0 ? t("archiveCount", { count: archivableIds.length }) : t("archive")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!inArchive}
              onClick={() =>
                runBulk(
                  () => bulkSetDocumentStatus({ documentIds: selectedInView, status: "active" }),
                  t("toasts.documentsRestored"),
                )
              }
            >
              <ArchiveRestore className="size-4" />
              {t("restore")}
            </Button>
            <Select
              value=""
              disabled={inArchive}
              onValueChange={(value) =>
                runBulk(
                  () =>
                    bulkSetDocumentCategory({
                      documentIds: selectedInView,
                      categoryId: value === "none" ? null : value,
                    }),
                  t("toasts.categoryUpdated"),
                )
              }
            >
              <SelectTrigger size="sm" className="w-40 rounded-[var(--radius-btn)]" aria-label={t("setCategory")}>
                <SelectValue placeholder={t("setCategory")} />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                <SelectItem value="none">{t("noCategory")}</SelectItem>
                {data.categories
                  .filter((item) => item.active)
                  .map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            {data.canDelete ? (
              <Button size="sm" variant="destructive" onClick={bulkDelete}>
                <Trash2 className="size-4" />
                {t("delete")}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={clearSelection}>
              <X className="size-4" />
              {t("clear")}
            </Button>
          </div>
        </section>
      ) : null}
      {view === "list" ? (
        <section className="overflow-hidden rounded-[var(--radius-card)] bg-card shadow-[var(--shadow-card)] duration-500 animate-in fade-in slide-in-from-bottom-3">
          <div
            className={`hidden gap-4 border-b border-hairline px-4 py-3 text-[11px] font-medium tracking-wide text-soft-ink md:grid ${DOCUMENT_LIST_GRID}`}
          >
            {data.canManage ? (
              <span className="flex items-center">
                <Checkbox checked={allInViewSelected} onCheckedChange={toggleSelectAll} aria-label={t("selectAll")} />
              </span>
            ) : (
              <span />
            )}
            <SortHeader label={t("columns.name")} sortKey="name" active={sortKey === "name"} dir={sortDir} onSort={onSort} />
            <span className="uppercase">{t("columns.status")}</span>
            <span className="uppercase">{t("columns.linkedTo")}</span>
            <span className="uppercase">{t("columns.owner")}</span>
            <SortHeader label={t("columns.expires")} sortKey="expires" active={sortKey === "expires"} dir={sortDir} onSort={onSort} />
            <SortHeader label={t("columns.updated")} sortKey="updated" active={sortKey === "updated"} dir={sortDir} onSort={onSort} />
          </div>
          {rows.length === 0 ? (
            <EmptyState
              canManage={data.canManage}
              empty={summary.total === 0}
              filtered={filtersActive}
              onUpload={() => setUploadOpen(true)}
              onGenerate={() => setGenerateOpen(true)}
              onClear={clearFilters}
            />
          ) : (
            <ul className="divide-y divide-hairline">
              {rows.map((document) => {
                const Icon = iconForDocument(document.mimeType);
                const isSelected = selectedIds.has(document.id);
                return (
                  <li
                    key={document.id}
                    className={`relative grid grid-cols-1 gap-2 px-4 py-3 transition-colors hover:bg-row-wash md:items-center md:gap-4 ${DOCUMENT_LIST_GRID} ${isSelected ? "bg-lime-wash" : ""}`}
                  >
                    {data.canManage ? (
                      <span className="absolute top-2 right-2 z-10 md:static md:flex md:items-center">
                        {/* A 44px tap target around the 16px box. */}
                        <label className="-m-2.5 flex cursor-pointer items-center p-2.5">
                          <Checkbox
                            checked={isSelected}
                            onCheckedChange={() => toggleSelected(document.id)}
                            aria-label={t("selectItem", { name: document.name })}
                          />
                        </label>
                      </span>
                    ) : (
                      <span className="hidden md:block" />
                    )}
                    <Link
                      href={`/dashboard/documents/${document.id}` as Route}
                      className="flex min-w-0 items-center gap-3 pr-8 outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-near-ink md:pr-0"
                    >
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-btn)] border border-hairline bg-pure-snow text-near-ink">
                        <Icon className="size-4" />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-near-ink">{document.name}</span>
                        <span className="mt-0.5 block truncate text-xs text-soft-ink">
                          {documentTypeLabel(document.mimeType, tLabels)} · {formatDocumentSize(document.sizeBytes)}
                          <span className="md:hidden"> · {formatDate(document.updatedAt, locale, viewerZone)}</span>
                        </span>
                      </span>
                    </Link>
                    <span className="flex items-center gap-2 pl-12 md:pl-0">
                      <StateCell document={document} />
                      <span className="text-xs text-soft-ink md:hidden">
                        <ExpiresCell document={document} />
                      </span>
                    </span>
                    <span className="hidden truncate text-xs text-soft-ink md:block">
                      {document.associationLabels.join(" · ")}
                    </span>
                    <span className="hidden items-center gap-2 truncate text-xs text-soft-ink md:flex">
                      <OwnerCell document={document} />
                    </span>
                    <span className="hidden text-xs text-soft-ink md:block">
                      <ExpiresCell document={document} />
                    </span>
                    <span className="hidden text-xs text-soft-ink md:block">{formatDate(document.updatedAt, locale, viewerZone)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : rows.length === 0 ? (
        <section className="overflow-hidden rounded-[var(--radius-card)] bg-card shadow-[var(--shadow-card)] duration-500 animate-in fade-in slide-in-from-bottom-3">
          <EmptyState
            canManage={data.canManage}
            empty={summary.total === 0}
            filtered={filtersActive}
            onUpload={() => setUploadOpen(true)}
            onGenerate={() => setGenerateOpen(true)}
            onClear={clearFilters}
          />
        </section>
      ) : (
        <section className="grid grid-cols-1 gap-3 duration-500 animate-in fade-in slide-in-from-bottom-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {rows.map((document) => {
            const Icon = iconForDocument(document.mimeType);
            const isSelected = selectedIds.has(document.id);
            return (
              <div
                key={document.id}
                className={`relative flex flex-col rounded-[var(--radius-card)] bg-card p-4 shadow-[var(--shadow-card)] transition-colors hover:bg-row-wash ${isSelected ? "ring-2 ring-near-ink" : ""}`}
              >
                {data.canManage ? (
                  <span className="absolute top-2 right-2 z-10">
                    <label className="flex cursor-pointer items-center p-2.5">
                      <Checkbox
                        checked={isSelected}
                        onCheckedChange={() => toggleSelected(document.id)}
                        aria-label={t("selectItem", { name: document.name })}
                      />
                    </label>
                  </span>
                ) : null}
                <Link
                  href={`/dashboard/documents/${document.id}` as Route}
                  className="flex flex-1 flex-col outline-none after:absolute after:inset-0 after:rounded-[var(--radius-card)] focus-visible:after:ring-2 focus-visible:after:ring-near-ink"
                >
                  <span className="flex size-10 items-center justify-center rounded-[var(--radius-btn)] bg-lime-wash text-sage-ink">
                    <Icon className="size-5" />
                  </span>
                  <span className="mt-3 line-clamp-2 text-sm font-medium text-near-ink">{document.name}</span>
                  <span className="mt-1 text-xs text-soft-ink">
                    {documentTypeLabel(document.mimeType, tLabels)} · {formatDocumentSize(document.sizeBytes)}
                  </span>
                  <span className="mt-1 truncate text-xs text-soft-ink">
                    {document.associationLabels.join(" · ")} · {document.ownerName ?? t("workspace")}
                  </span>
                  <span className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 pt-3">
                    <StateCell document={document} />
                    <span className="text-xs text-soft-ink">
                      {document.expiresAt ? t("expiresOn", { date: formatDate(document.expiresAt, locale, viewerZone) }) : t("updatedOn", { date: formatDate(document.updatedAt, locale, viewerZone) })}
                    </span>
                  </span>
                </Link>
              </div>
            );
          })}
        </section>
      )}
      {list.hasMore ? (
        <div className="flex justify-center">
          {/* Stays focusable while loading so keyboard users keep their place. */}
          <Button
            variant="outline"
            aria-disabled={list.loading || undefined}
            onClick={() => {
              if (list.loading) return;
              askedForMore.current = true;
              list.loadMore();
            }}
          >
            {t("loadMore")}
          </Button>
        </div>
      ) : null}
      <p ref={listEnd} tabIndex={-1} className="sr-only">
        {t("showingCount", { shown: rows.length, total: page.total })}
      </p>
      <UploadDialog
        key={linked ? `${linked.type}:${linked.id}:${linkedName}` : "none"}
        data={data}
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        defaultAssociation={linkedName && linked ? { ...linked, label: linkedName } : linked}
      />
      <GenerateDocumentDialog open={generateOpen} onOpenChange={setGenerateOpen} />
      <CategoryDialog data={data} open={categoriesOpen} onOpenChange={setCategoriesOpen} />
    </div>
  );
}
