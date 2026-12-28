"use client";

import { useFormatter, useTranslations } from "next-intl";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import type { Route } from "next";
import {
  CalendarClock,
  ArrowLeft,
  Bookmark,
  Briefcase,
  ChevronRight,
  ClipboardCheck,
  Link2,
  Layers,
  NotebookPen,
  SquareArrowOutUpRight,
  FileUp,
  Keyboard,
  ListChecks,
  ListTodo,
  Mail,
  MoveRight,
  ScanSearch,
  Settings,
  UserPlus,
  UserRoundCog,
  UserX,
  X,
  type LucideIcon,
  ClipboardPlus,
} from "lucide-react";

import { UserAvatar } from "@/components/ui/UserAvatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  BriefcaseIcon,
  MagnifyingGlassIcon,
  PlusCircleIcon,
  UserCircleIcon,
} from "@/components/ui/icons/command";
import { allNavItems, hasNavPermission } from "@/components/dashboard/nav-items";
import { useWorkspaceSearch } from "@/features/search/use-workspace-search";
import { presentResults } from "@/features/search/search-controller";
import {
  recentsViewerAction,
  visibleRecentsAction,
} from "@/features/search/actions";
import {
  browserRecentsStorage,
  filterRecentsByPermission,
  pruneExpiredRecents,
  readRecents,
  recentFromHit,
  recordRecent,
  removeRecent,
  sameRecent,
  type RecentSearchItem,
  type RecentsScope,
} from "@/features/search/recents";
import type { SearchGroupKey, WorkspaceSearchHit } from "@/features/search/results";
import {
  resultActionsFor,
  resultPath,
  type ResultActionId,
  type ResultTarget,
} from "@/features/search/result-actions";
import {
  assignTargetAction,
  paletteViewsAction,
  type AssignTarget,
  type PaletteView,
} from "@/features/search/palette-actions";
import { textsMatchQuery } from "@/features/search/query";
import { addToPoolAction } from "@/features/pool/actions";
import { AssignToJobModal } from "@/features/pool/AssignToJobModal";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { toast } from "@/lib/notification-island/toast";
import { COMMAND_MENU_TRIGGER_ID } from "@/components/dashboard/CommandMenuLoader";
import type { SearchRange } from "@/features/search/query";
import { AssistantAvatar, useHarlyAI } from "@/components/dashboard/HarlyAIContext";
import type { Permission } from "@/features/workspaces/permissions";
import {
  requestCandidateAction,
  useCandidateActions,
  type CandidateActionId,
} from "@/components/dashboard/shortcuts/candidate-actions";
import { openShortcutsHelp } from "@/components/dashboard/shortcuts/shortcut-ui-store";
import { SHORTCUTS, displayKey } from "@/components/dashboard/shortcuts/catalog";
import { confirmLeave } from "@/components/focus-mode/useUnsavedChangesGuard";
import { cn } from "@/lib/utils";
import { useSettingsSearch } from "@/features/settings/SettingsSearch";
import { goToSetting } from "@/features/settings/go-to-setting";
import {
  SETTINGS_ENTRIES,
  settingsViewer,
  visibleSettings,
} from "@/features/settings/settings-index";

const GROUP_ORDER: readonly SearchGroupKey[] = [
  "jobs",
  "candidates",
  "applications",
  "tasks",
  "people",
];

const GROUP_HEADINGS: Record<SearchGroupKey, string> = {
  jobs: "jobs",
  candidates: "candidates",
  applications: "applications",
  tasks: "tasks",
  people: "people",
};

const SKELETON_ROWS = 4;
/** The palette shows the best few; the settings search lists them all. */
const SETTINGS_ROWS = 5;

/** Actions on the open candidate page, in menu order, with what each needs. */
const CANDIDATE_ACTIONS: Array<{
  id: CandidateActionId;
  icon: LucideIcon;
  permission: Permission;
  shortcut?: keyof typeof SHORTCUTS;
}> = [
  { id: "move", icon: MoveRight, permission: "candidates:move", shortcut: "candidate.move" },
  { id: "reject", icon: UserX, permission: "candidates:edit", shortcut: "candidate.reject" },
  { id: "evaluate", icon: ClipboardCheck, permission: "collab:write", shortcut: "candidate.evaluate" },
  { id: "schedule", icon: CalendarClock, permission: "collab:write", shortcut: "candidate.schedule" },
  { id: "email", icon: Mail, permission: "collab:write" },
  { id: "followUp", icon: ClipboardPlus, permission: "tasks:write", shortcut: "candidate.followUp" },
  { id: "note", icon: NotebookPen, permission: "collab:write" },
  { id: "owner", icon: UserRoundCog, permission: "candidates:edit" },
];

const RESULT_ACTION_ICONS: Record<ResultActionId, LucideIcon> = {
  open: SquareArrowOutUpRight,
  copyLink: Link2,
  email: Mail,
  note: NotebookPen,
  schedule: CalendarClock,
  followUp: ClipboardPlus,
  move: MoveRight,
  owner: UserRoundCog,
  addToPool: Bookmark,
  assignJob: Briefcase,
};

const VIEW_ROWS = 5;

const LIST_CLASSES =
  "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group]]:px-2 [&_[cmdk-group]:not([hidden])_~[cmdk-group]]:pt-0 [&_[cmdk-input-wrapper]_svg]:h-5 [&_[cmdk-input-wrapper]_svg]:w-5 [&_[cmdk-input]]:h-12 [&_[cmdk-item]]:min-h-11 [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-2.5 [&_[cmdk-item]_svg]:h-5 [&_[cmdk-item]_svg]:w-5";

export function CommandMenu({
  open,
  onOpenChange,
  userPermissions,
  workspaceId,
  isOwner,
  isDemo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userPermissions: Permission[];
  workspaceId: string;
  isOwner: boolean;
  isDemo: boolean;
}) {
  // The rail only shows five destinations now, so the palette carries the full
  // index: it is the fast path to everything that moved behind More.
  const navText = useTranslations("shell.nav");
  const t = useTranslations("shell.commandMenu");
  const navItems = allNavItems().filter((item) =>
    hasNavPermission(item, userPermissions),
  );

  const router = useRouter();
  const { state, controller } = useWorkspaceSearch();
  const [input, setInput] = useState("");
  const [recents, setRecents] = useState<RecentSearchItem[]>([]);
  // Recents are stored per user, and the page does not pass the user id down,
  // so the palette asks the server. Until it answers, no recents show.
  const [viewerId, setViewerId] = useState<string | null>(null);
  const permissionKey = userPermissions.join(",");
  // The result whose actions the list shows instead of the results.
  const [target, setTarget] = useState<ResultTarget | null>(null);
  const [actionFilter, setActionFilter] = useState("");
  const [highlighted, setHighlighted] = useState("");
  const [views, setViews] = useState<PaletteView[]>([]);
  const [assigning, setAssigning] = useState<AssignTarget | null>(null);
  const confirm = useConfirm();
  const format = useFormatter();
  const pathname = usePathname();
  const recentsScope: RecentsScope | null = viewerId
    ? { userId: viewerId, workspaceId }
    : null;

  // Every close path (Escape, overlay, a result, ⌘K) flips `open`, so resetting
  // here clears the query and drops any in-flight answer in one place.
  useEffect(() => {
    if (open) return;
    queueMicrotask(() => {
      setInput("");
      setTarget(null);
      setActionFilter("");
    });
    controller.reset();
  }, [open, controller]);

  // Recents are keyed by user, so their id comes first.
  useEffect(() => {
    if (!open || viewerId) return;
    let cancelled = false;
    recentsViewerAction()
      .then((result) => {
        if (!cancelled && result.ok) setViewerId(result.userId);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, viewerId]);

  // Each time the palette opens, show this user's recents only when they are
  // recent enough, the viewer still has the group's permission and the server
  // confirms each record is still visible. Anything else is removed from storage.
  useEffect(() => {
    if (!open || !viewerId) return;
    const storage = browserRecentsStorage();
    const scope: RecentsScope = { userId: viewerId, workspaceId };
    pruneExpiredRecents(storage, scope);
    const stored = readRecents(storage, scope);
    const permitted = filterRecentsByPermission(
      stored,
      permissionKey.split(","),
    );
    for (const item of stored) {
      if (!permitted.some((kept) => sameRecent(kept, item))) {
        removeRecent(storage, scope, item);
      }
    }

    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setRecents([]);
    });
    if (permitted.length > 0) {
      visibleRecentsAction(
        permitted.map(({ group, id }) => ({ group, id })),
      ).then((result) => {
        if (cancelled || !result.ok) return;
        const isVisible = (item: RecentSearchItem) =>
          result.visible.some((ref) => sameRecent(ref, item));
        for (const item of permitted) {
          if (!isVisible(item)) removeRecent(storage, scope, item);
        }
        setRecents(permitted.filter(isVisible));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [open, viewerId, workspaceId, permissionKey]);

  // Asked once something is typed, so it never queues ahead of the recents. A
  // view saved or removed since the last time is reflected on the next one.
  const wantsViews = open && input.trim().length > 0;
  useEffect(() => {
    if (!wantsViews) return;
    let cancelled = false;
    paletteViewsAction()
      .then((next) => {
        if (!cancelled) setViews(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [wantsViews]);

  // The button that opened a result's actions is gone once they show.
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (target) inputRef.current?.focus();
  }, [target]);

  function handleInputChange(value: string) {
    if (target) {
      setActionFilter(value);
      return;
    }
    setInput(value);
    controller.setQuery(value);
  }

  function go(href: string) {
    onOpenChange(false);
    void confirmLeave().then((ok) => ok && router.push(href as Route));
  }

  // Hand the question to Harly AI instead of searching for it.
  const harly = useHarlyAI();
  function askHarly(text: string) {
    onOpenChange(false);
    harly.ask(text);
  }

  function openResult(item: RecentSearchItem) {
    if (recentsScope) {
      setRecents(recordRecent(browserRecentsStorage(), recentsScope, item));
    }
    go(item.href);
  }

  function dropRecent(item: RecentSearchItem) {
    if (recentsScope) {
      setRecents(removeRecent(browserRecentsStorage(), recentsScope, item));
    }
  }

  // Actions that open a drawer or dialog wait for the palette to finish
  // closing, so the focus it hands back does not steal focus from them.
  const afterClose = useRef<(() => void) | null>(null);
  function runAfterClose(action: () => void) {
    afterClose.current = action;
    onOpenChange(false);
  }

  function restoreTriggerFocus(event: Event) {
    const pending = afterClose.current;
    if (pending) {
      afterClose.current = null;
      event.preventDefault();
      pending();
      return;
    }
    const trigger = document.getElementById(COMMAND_MENU_TRIGGER_ID);
    if (!trigger) return;
    event.preventDefault();
    trigger.focus();
  }

  const candidateActions = useCandidateActions();

  function leaveActions() {
    setTarget(null);
    setActionFilter("");
  }

  /** Who the highlighted row stands for, if it stands for a person. */
  function highlightedTarget(): ResultTarget | null {
    for (const group of ["candidates", "applications"] as const) {
      const hit = results?.groups[group]?.hits.find((item) => `${group}-${item.id}` === highlighted);
      if (hit) return targetOfHit(hit);
    }
    const recent = recents.find((item) => `recent-${item.group}-${item.id}` === highlighted);
    return recent?.group === "candidates"
      ? { candidateId: recent.id, applicationId: null, name: recent.primary }
      : null;
  }

  function handleInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    const field = event.currentTarget;
    const empty = field.value.length === 0;
    if (target) {
      if (empty && (event.key === "ArrowLeft" || event.key === "Backspace")) {
        event.preventDefault();
        leaveActions();
      }
      return;
    }
    if (event.key !== "ArrowRight" || field.selectionStart !== field.value.length) return;
    const next = highlightedTarget();
    if (!next) return;
    event.preventDefault();
    setTarget(next);
  }

  function runResultAction(id: ResultActionId, on: ResultTarget) {
    const href = resultPath(on);
    const unavailable = () => toast.error(t("actionUnavailable", { name: on.name }));
    switch (id) {
      case "open":
        go(href);
        return;
      case "copyLink":
        onOpenChange(false);
        void navigator.clipboard
          .writeText(new URL(href, window.location.origin).toString())
          .then(() => toast.success(t("linkCopied")))
          .catch(() => toast.error(t("linkNotCopied")));
        return;
      // Both open a dialog of their own, which hands focus back to the header button.
      case "addToPool":
        runAfterClose(() => {
          document.getElementById(COMMAND_MENU_TRIGGER_ID)?.focus();
          void addToPool(on);
        });
        return;
      case "assignJob":
        runAfterClose(() => {
          document.getElementById(COMMAND_MENU_TRIGGER_ID)?.focus();
          void assignTargetAction(on.candidateId)
            .then((next) => (next ? setAssigning(next) : unavailable()))
            .catch(unavailable);
        });
        return;
      default: {
        // The candidate page owns these dialogs, so go there and ask it.
        const current = new URLSearchParams(window.location.search).get("application");
        const here =
          pathname === `/dashboard/candidates/${on.candidateId}` &&
          (!on.applicationId || on.applicationId === current);
        const entry = candidateActions[id];
        if (here && entry) {
          runAfterClose(entry.run);
          return;
        }
        if (here) {
          onOpenChange(false);
          unavailable();
          return;
        }
        requestCandidateAction({
          candidateId: on.candidateId,
          applicationId: on.applicationId,
          id,
          onUnavailable: unavailable,
        });
        go(href);
      }
    }
  }

  async function addToPool(on: ResultTarget) {
    const agreed = await confirm({
      title: t("poolTitle", { name: on.name }),
      description: t("poolDescription"),
      confirmLabel: t("resultActions.addToPool"),
    });
    if (!agreed) return;
    const result = await addToPoolAction({ candidateId: on.candidateId, source: "sourced" });
    if (result.success) toast.success(t("poolAdded", { name: on.name }));
    else toast.error(result.error ?? t("actionUnavailable", { name: on.name }));
  }
  const candidateItems = CANDIDATE_ACTIONS.filter(
    (item) =>
      candidateActions[item.id] && userPermissions.includes(item.permission),
  );
  const can = (permission: Permission) => userPermissions.includes(permission);

  // Local, so it answers as fast as one types, unlike the record search.
  const settingsEntries = useMemo(
    () => visibleSettings(SETTINGS_ENTRIES, settingsViewer(userPermissions, { isOwner, isDemo })),
    [userPermissions, isOwner, isDemo],
  );
  const settingsHits = useSettingsSearch(settingsEntries, input).slice(0, SETTINGS_ROWS);
  const hasSettings = settingsHits.length > 0;

  function openSetting(href: Route) {
    runAfterClose(() => {
      void goToSetting(router.push, href).then((left) => {
        if (!left) document.getElementById(COMMAND_MENU_TRIGGER_ID)?.focus();
      });
    });
  }

  const hasQuery = state.query.length > 0;
  const { results, stale: isStale, busy: isLoading } = presentResults(state);
  const totalHits = results
    ? GROUP_ORDER.reduce(
        (sum, group) => sum + (results.groups[group]?.hits.length ?? 0),
        0,
      )
    : 0;
  const hasResults = totalHits > 0;
  const showSkeleton = hasQuery && isLoading && !results;
  const showRecents = !hasQuery && recents.length > 0;
  const viewHits = hasQuery
    ? views.filter((view) => textsMatchQuery([view.name], input)).slice(0, VIEW_ROWS)
    : [];
  const hasViews = viewHits.length > 0;
  const showEmpty =
    hasQuery && state.status === "ready" && !hasResults && !hasSettings && !hasViews;
  const targetActions = target
    ? resultActionsFor(userPermissions).filter((id) =>
        textsMatchQuery([t(`resultActions.${id}`)], actionFilter),
      )
    : [];

  // cmdk keeps its highlight on a row that survives a search (a page under
  // Navigate), so Enter would skip what was just found. New results take it.
  const [answered, setAnswered] = useState(results);
  if (results !== answered && !isStale) {
    setAnswered(results);
    const group = GROUP_ORDER.find((key) => results?.groups[key]?.hits.length);
    if (group) setHighlighted(`${group}-${results!.groups[group]!.hits[0]!.id}`);
  }

  /** Where the person is in the latest application the viewer may see, and why they matched. */
  function contextLine(hit: WorkspaceSearchHit): string | null {
    const context = hit.context
      ? [
          t(`status.${hit.context.status}`),
          hit.context.jobTitle,
          format.dateTime(new Date(hit.context.at), { month: "short", year: "numeric" }),
        ].join(" · ")
      : null;
    const why = hit.matched?.length
      ? t("matchedIn", {
          fields: format.list(hit.matched.map((field) => t(`fields.${field}`)), { type: "conjunction" }),
        })
      : null;
    return [why, context].filter(Boolean).join(" · ") || null;
  }

  const announcement = target
    ? t("actionsAnnouncement", { name: target.name, count: targetActions.length })
    : state.status === "error"
      ? (state.error ?? t("searchError"))
      : state.status === "loading" && hasQuery
        ? t("searching")
        : hasQuery && state.status === "ready"
          ? t("resultsCount", { count: totalHits + settingsHits.length + viewHits.length })
          : "";

  const seeAllHref =
    results?.allResultsHref ??
    GROUP_ORDER.map((group) => results?.groups[group]?.seeAllHref).find(
      (href): href is string => Boolean(href),
    ) ??
    null;

  const dialog = (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        overlayClassName="backdrop-blur-sm"
        onCloseAutoFocus={restoreTriggerFocus}
        // Escape steps back from a result's actions before it closes.
        onEscapeKeyDown={(event) => {
          if (!target) return;
          event.preventDefault();
          leaveActions();
        }}
        className="top-0 left-0 h-dvh max-h-dvh w-screen max-w-none translate-x-0 translate-y-0 gap-0 rounded-none p-0 shadow-2xl duration-150 motion-reduce:animate-none sm:top-[12%] sm:left-[50%] sm:h-auto sm:max-h-[85dvh] sm:w-full sm:max-w-2xl sm:translate-x-[-50%] sm:translate-y-0 sm:rounded-[28px]"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t("search")}</DialogTitle>
          <DialogDescription>
            {t("description")}
          </DialogDescription>
        </DialogHeader>
        <Command
          shouldFilter={false}
          loop
          value={highlighted}
          onValueChange={setHighlighted}
          className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-popover text-popover-foreground"
        >
          <CommandInput
            ref={inputRef}
            icon={<MagnifyingGlassIcon className="size-5 shrink-0 text-ink-soft" />}
            placeholder={target ? t("actionsFor", { name: target.name }) : t("placeholder")}
            value={target ? actionFilter : input}
            onKeyDown={handleInputKeyDown}
            onValueChange={handleInputChange}
            className="text-base"
          />
          <CommandList
            aria-busy={isLoading}
            className={`min-h-0 flex-1 max-h-none p-2 sm:max-h-[min(460px,60vh)] ${LIST_CLASSES}`}
          >
            {target ? (
              <CommandGroup heading={t("actionsFor", { name: target.name })}>
                {targetActions.map((id) => {
                  const Icon = RESULT_ACTION_ICONS[id];
                  return (
                    <CommandItem
                      key={id}
                      value={`result-action-${id}`}
                      onSelect={() => runResultAction(id, target)}
                      className="gap-3 rounded-2xl"
                    >
                      <Icon className="size-4" strokeWidth={1.8} />
                      {t(`resultActions.${id}`)}
                    </CommandItem>
                  );
                })}
                <CommandItem value="result-action-back" onSelect={leaveActions} className="gap-3 rounded-2xl">
                  <ArrowLeft className="size-4" strokeWidth={1.8} />
                  {t("back")}
                </CommandItem>
              </CommandGroup>
            ) : null}

            {!target ? (
              <>
            {hasQuery && state.status === "error" ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-3 px-2 pt-3 pb-1 text-sm"
              >
                <span className="text-muted-foreground">{state.error}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => controller.retry()}
                >
                  {t("retry")}
                </Button>
              </div>
            ) : null}

            {showSkeleton ? (
              <div className="space-y-1 p-1">
                {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
                  <div
                    key={i}
                    className="spotlight-item-enter flex items-center gap-3 rounded-2xl px-2 py-2.5"
                    style={{ animationDelay: `${i * 40}ms` }}
                  >
                    <Skeleton className="size-9 shrink-0 rounded-xl" />
                    <div className="flex-1 space-y-1.5">
                      <Skeleton className="h-3.5 w-1/3 rounded-full" />
                      <Skeleton className="h-3 w-1/2 rounded-full" />
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            {showRecents ? (
              <CommandGroup heading={t("recent")}>
                {recents.map((item) => (
                  <div key={`${item.group}:${item.id}`} className="group relative">
                    <CommandItem
                      value={`recent-${item.group}-${item.id}`}
                      onSelect={() => openResult(item)}
                      className={cn("gap-3 rounded-2xl pe-12", item.group === "candidates" && "pe-22")}
                    >
                      <ResultIcon group={item.group} name={item.primary} />
                      <ResultText
                        primary={item.primary}
                        secondary={null}
                        highlight={[]}
                      />
                    </CommandItem>
                    {item.group === "candidates" ? (
                      <ActionsButton
                        label={t("actionsFor", { name: item.primary })}
                        className="right-12"
                        onClick={() => setTarget({ candidateId: item.id, applicationId: null, name: item.primary })}
                      />
                    ) : null}
                    <button
                      type="button"
                      aria-label={t("removeRecent", { name: item.primary })}
                      onClick={() => dropRecent(item)}
                      className="absolute top-1/2 right-2 flex size-8 -translate-y-1/2 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <X className="size-4" strokeWidth={1.8} />
                    </button>
                  </div>
                ))}
              </CommandGroup>
            ) : null}

            {!showSkeleton && results ? (
              <div
                className={
                  isStale
                    ? "opacity-60 transition-opacity duration-150 motion-reduce:transition-none"
                    : undefined
                }
              >
                {GROUP_ORDER.map((group) => {
                  const section = results.groups[group];
                  if (!section || section.hits.length === 0) return null;
                  return (
                    <CommandGroup key={group} heading={t(GROUP_HEADINGS[group])}>
                      {section.hits.map((hit) => {
                        const content = (
                          <>
                            <ResultIcon
                              group={hit.group}
                              name={hit.primary}
                              avatarUrl={hit.avatarUrl}
                            />
                            <ResultText
                              primary={hit.primary}
                              secondary={hit.secondary}
                              detail={contextLine(hit)}
                              highlight={hit.highlight}
                            />
                          </>
                        );
                        // Stale rows are plain elements: cmdk never registers them,
                        // so Enter cannot choose a row from an earlier query.
                        return isStale ? (
                          <div
                            key={`${hit.group}:${hit.id}`}
                            className="flex items-center gap-3 rounded-2xl px-2 py-2.5"
                          >
                            {content}
                          </div>
                        ) : (
                          <div key={`${hit.group}:${hit.id}`} className="relative">
                            <CommandItem
                              value={`${hit.group}-${hit.id}`}
                              onSelect={() => openResult(recentFromHit(hit))}
                              className={cn("gap-3 rounded-2xl", hit.candidateId && "pe-12")}
                            >
                              {content}
                            </CommandItem>
                            {hit.candidateId ? (
                              <ActionsButton
                                label={t("actionsFor", { name: hit.primary })}
                                className="right-2"
                                onClick={() => {
                                  const next = targetOfHit(hit);
                                  if (next) setTarget(next);
                                }}
                              />
                            ) : null}
                          </div>
                        );
                      })}
                    </CommandGroup>
                  );
                })}
              </div>
            ) : null}

            {hasSettings ? (
              <CommandGroup heading={t("settings")}>
                {settingsHits.map((hit) => (
                  <CommandItem
                    key={hit.entry.id}
                    value={`setting-${hit.entry.id}`}
                    onSelect={() => openSetting(hit.entry.href)}
                    className="gap-3 rounded-2xl"
                  >
                    <Settings className="size-4 shrink-0" strokeWidth={1.8} />
                    {/* Wraps: a truncated setting name is not enough to pick by. */}
                    <span className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
                      <span className="font-medium">{hit.title}</span>
                      <span className="text-xs text-muted-foreground">{hit.section}</span>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}

            {hasViews ? (
              <CommandGroup heading={t("views")}>
                {viewHits.map((view) => (
                  <CommandItem
                    key={`${view.surface}:${view.id}`}
                    value={`view-${view.surface}-${view.id}`}
                    onSelect={() => go(view.href)}
                    className="gap-3 rounded-2xl"
                  >
                    <Layers className="size-4" strokeWidth={1.8} />
                    <span className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
                      <span className="font-medium">{view.name}</span>
                      <span className="text-xs text-muted-foreground">{t(`surfaces.${view.surface}`)}</span>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ) : null}

            {showEmpty ? (
              <div className="spotlight-item-enter px-2 pt-3 pb-2 text-sm">
                <p className="text-muted-foreground">
                  {t("noMatches", { query: state.query })}
                </p>
                <ul className="mt-2 list-disc space-y-1 ps-5 text-muted-foreground">
                  <li>{t("checkSpelling")}</li>
                  <li>{t("searchHint")}</li>
                  <li>{t("profileHint")}</li>
                  <li>{t("taskHint")}</li>
                </ul>
              </div>
            ) : null}

            {hasQuery && harly.enabled ? (
              <CommandGroup>
                <CommandItem
                  value={`ask-harly-${state.query}`}
                  onSelect={() => askHarly(state.query)}
                  className="gap-3 rounded-2xl"
                >
                  <AssistantAvatar avatarUrl={harly.assistant.avatarUrl} size={16} className="size-4 shrink-0 rounded-full" />
                  <span className="min-w-0 flex-1 truncate">
                    {t("askQuery", { name: harly.assistant.name, query: state.query })}
                  </span>
                  <kbd className="font-chrome text-[11px] text-quiet-mist">AI</kbd>
                </CommandItem>
              </CommandGroup>
            ) : null}

            {hasQuery && hasResults && seeAllHref && !isStale ? (
              <CommandGroup>
                <CommandItem
                  value="see-all-results"
                  onSelect={() => go(seeAllHref)}
                  className="gap-3 rounded-2xl"
                >
                  <MagnifyingGlassIcon className="size-4 shrink-0 text-ink-soft" />
                  {t("seeAll", { query: state.query })}
                </CommandItem>
              </CommandGroup>
            ) : null}

            {showRecents || hasResults || hasSettings || hasViews || showEmpty ? (
              <CommandSeparator className="my-2" />
            ) : null}

            {!showSkeleton ? (
              <>
                <CommandGroup heading={t("navigate")}>
                  {navItems.map((item) => (
                    <CommandItem
                      key={item.href}
                      value={`nav-${navText(item.messageKey)}`}
                      onSelect={() => go(item.href)}
                      className="gap-3 rounded-2xl"
                    >
                      <item.icon className="size-4" strokeWidth={1.8} />
                      {navText(item.messageKey)}
                    </CommandItem>
                  ))}
                </CommandGroup>
                {candidateItems.length > 0 ? (
                  <CommandGroup heading={t("thisCandidate")}>
                    {candidateItems.map((item) => {
                      const entry = candidateActions[item.id];
                      if (!entry) return null;
                      return (
                        <CommandItem
                          key={item.id}
                          value={`candidate-${item.id}`}
                          onSelect={() => runAfterClose(entry.run)}
                          className="gap-3 rounded-2xl"
                        >
                          <item.icon className="size-4" strokeWidth={1.8} />
                          <span className="flex-1">{entry.label}</span>
                          {item.shortcut ? (
                            <kbd className="font-chrome text-[11px] text-quiet-mist">
                              {displayKey(SHORTCUTS[item.shortcut].keys)}
                            </kbd>
                          ) : null}
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                ) : null}
                <CommandGroup heading={t("actions")}>
                  {can("candidates:edit") ? (
                    <>
                      <CommandItem
                        value="action-new-candidate"
                        onSelect={() => go("/dashboard/candidates?new=1")}
                        className="gap-3 rounded-2xl"
                      >
                        <UserPlus className="size-4" strokeWidth={1.8} />
                        {t("newCandidate")}
                      </CommandItem>
                      <CommandItem
                        value="action-import-candidates"
                        onSelect={() => go("/dashboard/candidates/import?source=csv")}
                        className="gap-3 rounded-2xl"
                      >
                        <FileUp className="size-4" strokeWidth={1.8} />
                        {t("importCandidates")}
                      </CommandItem>
                    </>
                  ) : null}
                  {can("tasks:write") ? (
                    <CommandItem
                      value="action-new-task"
                      onSelect={() => go("/dashboard/tasks?new=1")}
                      className="gap-3 rounded-2xl"
                    >
                      <ListTodo className="size-4" strokeWidth={1.8} />
                      {t("newTask")}
                    </CommandItem>
                  ) : null}
                  {can("candidates:view") ? (
                    <CommandItem
                      value="action-review-queue"
                      onSelect={() => go("/dashboard/candidates?queue=review")}
                      className="gap-3 rounded-2xl"
                    >
                      <ScanSearch className="size-4" strokeWidth={1.8} />
                      <span className="flex-1">{t("reviewQueue")}</span>
                      <kbd className="font-chrome text-[11px] text-quiet-mist">G R</kbd>
                    </CommandItem>
                  ) : null}
                  <CommandItem
                    value="action-keyboard-shortcuts"
                    onSelect={() => runAfterClose(openShortcutsHelp)}
                    className="gap-3 rounded-2xl"
                  >
                    <Keyboard className="size-4" strokeWidth={1.8} />
                    <span className="flex-1">{t("shortcuts")}</span>
                    <kbd className="font-chrome text-[11px] text-quiet-mist">?</kbd>
                  </CommandItem>
                  {harly.enabled ? (
                  <CommandItem
                    value="action-ask-harly"
                    onSelect={() => askHarly("")}
                    className="gap-3 rounded-2xl"
                  >
                    <AssistantAvatar avatarUrl={harly.assistant.avatarUrl} size={16} className="size-4 shrink-0 rounded-full" />
                    <span className="flex-1">{t("ask", { name: harly.assistant.name })}</span>
                    <kbd className="font-chrome text-[11px] text-quiet-mist">⌘J</kbd>
                  </CommandItem>
                  ) : null}
                  <CommandItem
                    value="action-new-job"
                    onSelect={() => go("/dashboard/jobs/new")}
                    className="gap-3 rounded-2xl"
                  >
                    <PlusCircleIcon />
                    {t("newJob")}
                  </CommandItem>
                  <CommandItem
                    value="action-account"
                    onSelect={() => go("/account")}
                    className="gap-3 rounded-2xl"
                  >
                    <UserCircleIcon />
                    {t("accountSettings")}
                  </CommandItem>
                </CommandGroup>
              </>
            ) : null}
              </>
            ) : null}
          </CommandList>

          <p aria-live="polite" className="sr-only">
            {announcement}
          </p>

          <div className="hidden items-center gap-3 border-t px-4 py-2.5 text-xs text-muted-foreground sm:flex">
            <span className="flex items-center gap-1">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> {t("navigateAction")}
            </span>
            <span className="flex items-center gap-1">
              <Kbd>↵</Kbd> {t("select")}
            </span>
            <span className="flex items-center gap-1">
              <Kbd>{target ? "←" : "→"}</Kbd> {target ? t("back") : t("actions")}
            </span>
            <span className="ms-auto flex items-center gap-1">
              <Kbd>esc</Kbd> {t("close")}
            </span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );

  return (
    <>
      {dialog}
      {assigning ? (
        <AssignToJobModal
          open
          onOpenChange={(next) => {
            if (!next) setAssigning(null);
          }}
          candidateId={assigning.id}
          candidateName={assigning.name}
          candidateEmail={assigning.email}
          jobs={assigning.jobs}
        />
      ) : null}
    </>
  );
}

function targetOfHit(hit: WorkspaceSearchHit): ResultTarget | null {
  return hit.candidateId
    ? {
        candidateId: hit.candidateId,
        applicationId: hit.group === "applications" ? hit.id : null,
        name: hit.primary,
      }
    : null;
}

/** The pointer and touch way into a result's actions; the keyboard uses →. */
function ActionsButton({ label, className, onClick }: { label: string; className: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={cn(
        "absolute top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        className,
      )}
    >
      <ChevronRight className="size-4" strokeWidth={1.8} />
    </button>
  );
}

function ResultIcon({
  group,
  name,
  avatarUrl = null,
}: {
  group: SearchGroupKey;
  name: string;
  avatarUrl?: string | null;
}) {
  if (group === "jobs") {
    return (
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-sage">
        <BriefcaseIcon className="text-sage-ink" />
      </span>
    );
  }
  if (group === "tasks") {
    return (
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-kraft">
        <ListChecks className="size-4 text-ink-soft" strokeWidth={1.8} />
      </span>
    );
  }
  return (
    <UserAvatar
      name={name}
      src={avatarUrl}
      size="md"
      // The palette item's `[&_svg]:size-4` rule would otherwise shrink the
      // generated avatar to 16px in the corner of its circle.
      className="shrink-0 [&_svg]:size-full!"
    />
  );
}

function ResultText({
  primary,
  secondary,
  detail = null,
  highlight,
}: {
  primary: string;
  secondary: string | null;
  detail?: string | null;
  highlight: SearchRange[];
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <span className="truncate font-medium">
        <Highlighted text={primary} ranges={highlight} />
      </span>
      {secondary ? (
        <span className="truncate text-xs text-muted-foreground">{secondary}</span>
      ) : null}
      {/* Wraps: the reason and the job are what tells two people apart. */}
      {detail ? (
        <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{detail}</span>
      ) : null}
    </div>
  );
}

function Highlighted({ text, ranges }: { text: string; ranges: SearchRange[] }) {
  if (ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (range.start > cursor) parts.push(text.slice(cursor, range.start));
    parts.push(
      <mark
        key={index}
        className="rounded-[4px] bg-sage-wash px-0.5 font-semibold text-foreground"
      >
        {text.slice(range.start, range.end)}
      </mark>,
    );
    cursor = range.end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border bg-kraft px-1.5 font-mono text-[0.7rem] font-medium text-ink-soft">
      {children}
    </kbd>
  );
}
