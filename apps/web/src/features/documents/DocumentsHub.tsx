"use client";

import { useLocale, useTranslations } from "next-intl";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronsUpDown,
  FileText,
  FolderCog,
  LayoutGrid,
  List,
  MoreHorizontal,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "@/lib/notification-island/toast";

import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { DropOverlay } from "@/components/ui/drop-zone";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FilterChip } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/PageHeader";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { StatusPill } from "@/components/ui/status-pill";
import { documentStateTone, TONE_TEXT_CLASS, type StatusTone } from "@/lib/status-tone";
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
import { GenerateDocumentDialog } from "./GenerateDocumentDialog";
import {
  DOCUMENT_LIST_GRID,
  isSignatureStatus,
  SIGNATURE_STATUSES,
  describeExpiry,
  documentStateMeta,
  documentTypeLabel,
  formatDocumentSize,
  type DocumentHubData,
  type DocumentListItem,
} from "./shared";
import { EmptyState } from "@/components/ui/empty-state";

/** Which slice of the library the stat tiles are filtering to. */
export type HubFocus = "active" | "pending" | "expiring" | "lapsed" | "archived";
type SortKey = "updated" | "name" | "expires";
type SortDir = "asc" | "desc";
type Linked = { type: "candidate" | "job"; id: string } | null;

export type DocumentsHubFilters = {
  candidateId?: string;
  jobId?: string;
  focus?: string;
  q?: string;
  category?: string;
  signature?: string;
  mine?: string;
  sort?: string;
};

const DAY = 86_400_000;
const FOCUSES: HubFocus[] = ["active", "pending", "expiring", "lapsed", "archived"];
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

function matchesFocus(document: DocumentListItem, focus: HubFocus, now: number) {
  if (focus === "archived") return document.status === "archived";
  if (document.status !== "active") return false;
  if (focus === "active") return true;
  if (focus === "pending") return document.signatureStatus === "pending";
  const expires = document.expiresAt ? new Date(document.expiresAt).getTime() : null;
  if (expires === null) return false;
  if (focus === "expiring") return expires >= now && expires <= now + 30 * DAY;
  // A completed contract past its date is history, not something to chase.
  return expires < now && document.signatureStatus !== "signed";
}

function StateCell({ document }: { document: DocumentListItem }) {
  const tLabels = useTranslations("labels.documents");
  const state = documentStateMeta(document, tLabels);
  return (
    <StatusPill size="sm" tone={state.tone}>
      {state.label}
    </StatusPill>
  );
}

function ExpiresCell({ document }: { document: DocumentListItem }) {
  const t = useTranslations("features.documents.documentsHub");
  const tLabels = useTranslations("labels.documents");
  const locale = useLocale();
  const hint = describeExpiry(document.expiresAt, tLabels);
  if (!document.expiresAt || !hint) return <span className="text-faint-ink">{t("noDate")}</span>;
  return (
    <span
      className={cn(
        hint.tone === "danger" && document.signatureStatus !== "signed" && TONE_TEXT_CLASS.danger,
        hint.tone === "warning" && TONE_TEXT_CLASS.warning,
      )}
      title={hint.days < 0 ? t("passedTitle", { label: hint.label }) : t("expiresTitle", { label: hint.label })}
    >
      {formatDate(document.expiresAt, locale)}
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

/** Empty library or no matches, through the shared EmptyState. */
function DocumentsEmpty({
  data,
  filtered,
  onUpload,
  onGenerate,
  onClear,
}: {
  data: DocumentHubData;
  filtered: boolean;
  onUpload: () => void;
  onGenerate: () => void;
  onClear: () => void;
}) {
  const t = useTranslations("features.documents.documentsHub");
  const empty = data.documents.length === 0;
  return (
    <EmptyState
      variant="filtered"
      icon={FolderCog}
      title={empty ? t("emptyLibraryTitle") : t("noMatchesTitle")}
      description={empty ? t("emptyLibraryHint") : t("noMatchesHint")}
      action={
        empty && data.canManage ? (
          <Button size="sm" onClick={onUpload}>
            <Upload className="size-4" />
            {t("uploadFirst")}
          </Button>
        ) : !empty && filtered ? (
          <Button size="sm" variant="outline" onClick={onClear}>
            {t("clearFilters")}
          </Button>
        ) : undefined
      }
      secondaryAction={
        empty && data.canManage ? (
          <Button size="sm" variant="outline" onClick={onGenerate}>
            <FileText className="size-4" />
            {t("generateFromTemplate")}
          </Button>
        ) : undefined
      }
    />
  );
}

/** Searchable "linked to" picker over candidates and jobs. */
function LinkedPicker({
  options,
  value,
  onChange,
}: {
  options: DocumentHubData["associationOptions"];
  value: Linked;
  onChange: (next: Linked) => void;
}) {
  const t = useTranslations("features.documents.documentsHub");
  const [open, setOpen] = useState(false);
  const current = value
    ? options.find((option) => option.type === value.type && option.id === value.id)
    : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("linkedPicker.label")}
          className={cn(
            "inline-flex h-9 items-center gap-1.5 rounded-full border border-transparent bg-soft-kraft px-3.5 text-[13px] outline-none hover:bg-row-wash focus-visible:ring-[3px] focus-visible:ring-near-ink/20",
            value && "bg-sage-wash",
          )}
        >
          <span className="text-soft-ink">{t("filters.linkedTo")}</span>
          <span className="max-w-32 truncate font-medium text-near-ink">
            {current?.label ?? (value ? t("linkedPicker.selected") : t("filters.anyone"))}
          </span>
          <ChevronsUpDown className="size-3.5 text-faint-ink" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        <Command>
          <CommandInput placeholder={t("linkedPicker.searchPlaceholder")} />
          <CommandList>
            <CommandEmpty>{t("linkedPicker.nothingFound")}</CommandEmpty>
            {value ? (
              <CommandGroup>
                <CommandItem
                  onSelect={() => {
                    onChange(null);
                    setOpen(false);
                  }}
                >
                  <X className="size-4" />
                  {t("linkedPicker.clearSelection")}
                </CommandItem>
              </CommandGroup>
            ) : null}
            {(["candidate", "job"] as const).map((type) => (
              <CommandGroup key={type} heading={type === "candidate" ? t("linkedPicker.candidates") : t("linkedPicker.jobs")}>
                {options
                  .filter((option) => option.type === type)
                  .map((option) => (
                    <CommandItem
                      key={option.id}
                      value={`${type} ${option.label} ${option.id}`}
                      onSelect={() => {
                        onChange({ type, id: option.id });
                        setOpen(false);
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      {value?.id === option.id ? <Check className="size-4" /> : null}
                    </CommandItem>
                  ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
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
      className="inline-flex items-center gap-1 text-left outline-none hover:text-near-ink focus-visible:text-near-ink"
    >
      {label}
      {active ? dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : null}
      {active ? <span className="sr-only">{dir === "asc" ? t("sortedAscending") : t("sortedDescending")}</span> : null}
    </button>
  );
}

/**
 * The records a document is linked to, by name, each opening its page. The
 * links sit above the row's own link (`relative z-10`).
 */
function LinkedRecords({ document, fallback }: { document: DocumentListItem; fallback: string }) {
  if (document.associations.length === 0) {
    return <span className="text-soft-ink">{document.associationLabels.join(" · ") || fallback}</span>;
  }
  return (
    <>
      {document.associations.map((linked, index) => (
        <span key={`${linked.type}:${linked.id}`}>
          {index > 0 ? <span className="text-faint-ink"> · </span> : null}
          {linked.href ? (
            <Link
              href={linked.href as Route}
              className="relative z-10 rounded-sm text-near-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
            >
              {linked.name}
            </Link>
          ) : (
            <span className="text-soft-ink">{linked.name}</span>
          )}
        </span>
      ))}
    </>
  );
}

export function DocumentsHub({
  data,
  initialFilters = {},
  canManageTemplates = false,
}: {
  data: DocumentHubData;
  initialFilters?: DocumentsHubFilters;
  canManageTemplates?: boolean;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const t = useTranslations("features.documents.documentsHub");
  const tLabels = useTranslations("labels.documents");
  const locale = useLocale();
  const sortLabelMap = sortLabels(t);
  const [query, setQuery] = useState(initialFilters.q ?? "");
  const [category, setCategory] = useState(initialFilters.category ?? "all");
  const [focus, setFocus] = useState<HubFocus>(
    FOCUSES.includes(initialFilters.focus as HubFocus) ? (initialFilters.focus as HubFocus) : "active",
  );
  const [signature, setSignature] = useState(
    initialFilters.signature && isSignatureStatus(initialFilters.signature) ? initialFilters.signature : "all",
  );
  const [mine, setMine] = useState(initialFilters.mine === "1");
  const [linked, setLinked] = useState<Linked>(
    initialFilters.candidateId
      ? { type: "candidate", id: initialFilters.candidateId }
      : initialFilters.jobId
        ? { type: "job", id: initialFilters.jobId }
        : null,
  );
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>(() => {
    const [key, dir] = (initialFilters.sort ?? "").split(":");
    return key === "name" || key === "expires" || key === "updated"
      ? { key, dir: dir === "asc" ? "asc" : "desc" }
      : { key: "updated", dir: "desc" };
  });
  const [uploadOpen, setUploadOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [view, setView] = useState<"list" | "grid">("list");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pageDragging, setPageDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null);
  const dragDepth = useRef(0);

  const linkedName = linked
    ? data.associationOptions.find((option) => option.type === linked.type && option.id === linked.id)?.label ?? null
    : null;

  // Keep the filters in the URL (shareable, survives refresh) without a server round trip.
  function syncUrl(next: {
    focus: HubFocus; q: string; category: string; signature: string; mine: boolean; linked: Linked; sort: { key: SortKey; dir: SortDir };
  }) {
    const params = new URLSearchParams();
    if (next.focus !== "active") params.set("focus", next.focus);
    if (next.q.trim()) params.set("q", next.q.trim());
    if (next.category !== "all") params.set("category", next.category);
    if (next.signature !== "all") params.set("signature", next.signature);
    if (next.mine) params.set("mine", "1");
    if (next.linked) params.set(next.linked.type === "candidate" ? "candidateId" : "jobId", next.linked.id);
    if (next.sort.key !== "updated" || next.sort.dir !== "desc") params.set("sort", `${next.sort.key}:${next.sort.dir}`);
    const qs = params.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }
  const current = { focus, q: query, category, signature, mine, linked, sort };
  function update<K extends keyof typeof current>(key: K, value: (typeof current)[K]) {
    syncUrl({ ...current, [key]: value });
  }

  const [now] = useState(() => Date.now());
  const counts = useMemo(() => {
    const result = {} as Record<HubFocus, number>;
    for (const key of FOCUSES) result[key] = data.documents.filter((d) => matchesFocus(d, key, now)).length;
    return result;
  }, [data.documents, now]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const rows = data.documents.filter((document) => {
      if (!matchesFocus(document, focus, now)) return false;
      if (linked) {
        const ids = linked.type === "candidate" ? document.candidateIds : document.jobIds;
        if (!ids.includes(linked.id)) return false;
      }
      if (
        needle &&
        !`${document.name} ${document.originalName} ${document.ownerName ?? ""} ${document.associationLabels.join(" ")}`
          .toLowerCase()
          .includes(needle)
      )
        return false;
      if (category !== "all" && document.category?.id !== category) return false;
      if (signature !== "all" && document.signatureStatus !== signature) return false;
      if (
        mine &&
        document.ownerId !== data.currentUserId &&
        !document.assignments.some((assignment) => assignment.userId === data.currentUserId)
      )
        return false;
      return true;
    });
    const sign = sort.dir === "asc" ? 1 : -1;
    return rows.sort((a, b) => {
      if (sort.key === "name") return a.name.localeCompare(b.name) * sign;
      if (sort.key === "expires") {
        // Documents without a date always sink to the bottom.
        if (!a.expiresAt && !b.expiresAt) return 0;
        if (!a.expiresAt) return 1;
        if (!b.expiresAt) return -1;
        return (new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime()) * sign;
      }
      return (new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime()) * sign;
    });
  }, [data.documents, data.currentUserId, query, category, focus, signature, mine, linked, sort, now]);

  const filtersActive =
    query.trim() !== "" || category !== "all" || signature !== "all" || mine || linked !== null || focus !== "active";
  function clearFilters() {
    setQuery("");
    setCategory("all");
    setSignature("all");
    setMine(false);
    setLinked(null);
    setFocus("active");
    syncUrl({ focus: "active", q: "", category: "all", signature: "all", mine: false, linked: null, sort });
  }

  const filteredIds = filtered.map((document) => document.id);
  const selectedDocs = filtered.filter((document) => selectedIds.has(document.id));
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
    const next = { key, dir: sort.key === key && sort.dir === "asc" ? ("desc" as const) : ("asc" as const) };
    setSort(next);
    update("sort", next);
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
  const tiles: Array<{ key: HubFocus; label: string; tone: StatusTone }> = [
    { key: "active", label: t("tiles.active"), tone: "neutral" },
    { key: "pending", label: t("tiles.awaitingSignature"), tone: documentStateTone("pending") },
    { key: "expiring", label: t("tiles.expiring"), tone: "warning" },
    { key: "lapsed", label: t("tiles.datePassed"), tone: documentStateTone("lapsed") },
    { key: "archived", label: t("tiles.archived"), tone: documentStateTone("archived") },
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
      <PageHeader
        className="duration-500 animate-in fade-in slide-in-from-bottom-1"
        title={t("title")}
        tabs={<DocumentsWorkspaceTabs active="files" canReadDocuments canManageTemplates={canManageTemplates} />}
        actions={
          <>
            {/* Below 1280 px the secondary actions fold into one menu so the header keeps one row. */}
            <Button variant="outline" className="max-xl:hidden" onClick={() => setCategoriesOpen(true)}>
              <FolderCog className="size-4" />
              {t("categories")}
            </Button>
            {data.canManage ? (
              <Button variant="outline" className="max-xl:hidden" onClick={() => setGenerateOpen(true)}>
                <FileText className="size-4" />
                {t("generateDocument")}
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" className="xl:hidden" aria-label={t("moreActions")} title={t("moreActions")}>
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setCategoriesOpen(true)}>
                  <FolderCog />
                  {t("categories")}
                </DropdownMenuItem>
                {data.canManage ? (
                  <DropdownMenuItem onSelect={() => setGenerateOpen(true)}>
                    <FileText />
                    {t("generateDocument")}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
            {data.canManage ? (
              <>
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
                update("linked", null);
              }}
              aria-label={t("clearLinkedFilter")}
              className="rounded-full p-1 text-soft-ink transition-colors hover:bg-soft-kraft hover:text-near-ink"
            >
              <X className="size-3.5" />
            </button>
          </span>
        </Callout>
      ) : null}
      <StatTileRow label={t("tiles.label")}>
        {tiles.map((tile) => (
          <StatTile
            key={tile.key}
            kind="status"
            tone={tile.tone}
            label={tile.label}
            value={counts[tile.key]}
            selected={focus === tile.key}
            muted={counts[tile.key] === 0}
            onSelect={() => {
              setFocus(tile.key);
              clearSelection();
              update("focus", tile.key);
            }}
          />
        ))}
      </StatTileRow>
      <section className="space-y-3 duration-500 animate-in fade-in slide-in-from-bottom-2">
        <div className="flex flex-col gap-2 lg:flex-row lg:flex-wrap">
          <div className="relative min-w-0 flex-1 lg:min-w-64">
            <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-soft-ink" />
            <Input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                update("q", event.target.value);
              }}
              placeholder={t("searchPlaceholder")}
              aria-label={t("searchLabel")}
              className="h-9 rounded-full pl-10"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <FilterChip
              label={t("filters.category")}
              value={category}
              onChange={(value) => {
                setCategory(value);
                update("category", value);
              }}
              options={["all", ...data.categories.filter((item) => item.active).map((item) => item.id)]}
              labelMap={{ all: t("filters.all"), ...Object.fromEntries(data.categories.map((item) => [item.id, item.name])) }}
              allValue="all"
            />
            <FilterChip
              label={t("filters.signature")}
              value={signature}
              onChange={(value) => {
                setSignature(value);
                update("signature", value);
              }}
              options={["all", ...SIGNATURE_STATUSES]}
              labelMap={{ all: t("filters.all"), ...Object.fromEntries(SIGNATURE_STATUSES.map((key) => [key, tLabels(`signatureStatus.${key}`)])) }}
              allValue="all"
            />
            <FilterChip
              label={t("filters.owner")}
              value={mine ? "mine" : "all"}
              onChange={(value) => {
                setMine(value === "mine");
                update("mine", value === "mine");
              }}
              options={["all", "mine"]}
              labelMap={{ all: t("filters.anyone"), mine: t("filters.me") }}
              allValue="all"
            />
            <LinkedPicker
              options={data.associationOptions}
              value={linked}
              onChange={(next) => {
                setLinked(next);
                update("linked", next);
              }}
            />
            <FilterChip
              label={t("filters.sort")}
              value={`${sort.key}:${sort.dir}`}
              onChange={(value) => {
                const [key, dir] = value.split(":") as [SortKey, SortDir];
                setSort({ key, dir });
                update("sort", { key, dir });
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
          {t("showingCount", { shown: filtered.length, total: data.documents.length })}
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
            className={`hidden h-10 items-center gap-4 border-b border-hairline bg-card-inset px-4 text-caption font-medium text-soft-ink md:grid ${DOCUMENT_LIST_GRID}`}
          >
            {data.canManage ? (
              <span className="flex items-center">
                <Checkbox checked={allInViewSelected} onCheckedChange={toggleSelectAll} aria-label={t("selectAll")} />
              </span>
            ) : (
              <span />
            )}
            <SortHeader label={t("columns.name")} sortKey="name" active={sort.key === "name"} dir={sort.dir} onSort={onSort} />
            <span>{t("columns.status")}</span>
            <span>{t("columns.linkedTo")}</span>
            <span>{t("columns.owner")}</span>
            <SortHeader label={t("columns.expires")} sortKey="expires" active={sort.key === "expires"} dir={sort.dir} onSort={onSort} />
            <SortHeader label={t("columns.updated")} sortKey="updated" active={sort.key === "updated"} dir={sort.dir} onSort={onSort} />
          </div>
          {filtered.length === 0 ? (
            <DocumentsEmpty
              data={data}
              filtered={filtersActive}
              onUpload={() => setUploadOpen(true)}
              onGenerate={() => setGenerateOpen(true)}
              onClear={clearFilters}
            />
          ) : (
            <ul className="divide-y divide-hairline">
              {filtered.map((document) => {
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
                          <span className="md:hidden"> · {formatDate(document.updatedAt, locale)}</span>
                        </span>
                      </span>
                    </Link>
                    <span className="flex items-center gap-2 pl-12 md:pl-0">
                      <StateCell document={document} />
                      <span className="text-xs text-soft-ink md:hidden">
                        <ExpiresCell document={document} />
                      </span>
                    </span>
                    <span className="hidden min-w-0 truncate text-small md:block">
                      <LinkedRecords document={document} fallback={t("workspace")} />
                    </span>
                    <span className="hidden items-center gap-2 truncate text-xs text-soft-ink md:flex">
                      <OwnerCell document={document} />
                    </span>
                    <span className="hidden text-xs text-soft-ink md:block">
                      <ExpiresCell document={document} />
                    </span>
                    <span className="hidden text-xs text-soft-ink md:block">{formatDate(document.updatedAt, locale)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : filtered.length === 0 ? (
        <section className="overflow-hidden rounded-[var(--radius-card)] bg-card shadow-[var(--shadow-card)] duration-500 animate-in fade-in slide-in-from-bottom-3">
          <DocumentsEmpty
            data={data}
            filtered={filtersActive}
            onUpload={() => setUploadOpen(true)}
            onGenerate={() => setGenerateOpen(true)}
            onClear={clearFilters}
          />
        </section>
      ) : (
        <section className="grid grid-cols-1 gap-3 duration-500 animate-in fade-in slide-in-from-bottom-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filtered.map((document) => {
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
                    {document.associationLabels.join(" · ")}
                  </span>
                  <span className="truncate text-xs text-soft-ink">
                    {document.ownerName ? t("ownerLabel", { name: document.ownerName }) : t("workspace")}
                  </span>
                  <span className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 pt-3">
                    <StateCell document={document} />
                    <span className="text-xs text-soft-ink">
                      {document.expiresAt ? t("expiresOn", { date: formatDate(document.expiresAt, locale) }) : t("updatedOn", { date: formatDate(document.updatedAt, locale) })}
                    </span>
                  </span>
                </Link>
              </div>
            );
          })}
        </section>
      )}
      <UploadDialog
        key={linked ? `${linked.type}:${linked.id}` : "none"}
        data={data}
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        defaultAssociation={linked}
      />
      <GenerateDocumentDialog open={generateOpen} onOpenChange={setGenerateOpen} />
      <CategoryDialog data={data} open={categoriesOpen} onOpenChange={setCategoriesOpen} />
    </div>
  );
}
