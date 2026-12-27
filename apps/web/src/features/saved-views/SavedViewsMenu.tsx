"use client";

import { useEffect, useEffectEvent, useState, useTransition } from "react";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Bookmark, Check, MoreHorizontal, Star, Users, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/lib/notification-island/toast";

import {
  deleteViewAction,
  duplicateViewAction,
  saveViewAction,
  setDefaultViewAction,
  updateViewAction,
  type SavedViewResult,
} from "./actions";
import {
  MAX_SAVED_VIEW_NAME_LENGTH,
  sanitizeViewQuery,
  savedViewHref,
  type SavedViewItem,
  type SavedViewSurface,
} from "./shared";

/**
 * "Views" menu of a list: the member's own views and the team's. The filters
 * live in the URL, so saving reads the address bar at click time (the list
 * mirrors its filters there as they change).
 */
export function SavedViewsMenu({
  surface,
  views,
  canShare = false,
}: {
  surface: SavedViewSurface;
  views: readonly SavedViewItem[];
  /** Whether the viewer may share views with the team. */
  canShare?: boolean;
}) {
  const t = useTranslations("features.savedViews");
  const router = useRouter();
  const confirm = useConfirm();
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [share, setShare] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; version: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // Opening a list with a bare address shows the person's default view. Only on
  // arrival, so clearing the filters afterwards stays cleared.
  const openDefault = useEffectEvent(() => {
    const view = views.find((item) => item.isDefault);
    if (view?.query && window.location.search === "") {
      router.replace(savedViewHref(surface, view.query) as Route);
    }
  });
  useEffect(() => openDefault(), []);

  const current = sanitizeViewQuery(surface, searchParams.toString());
  const applied = views.find(
    (view) => view.missing.length > 0 && sanitizeViewQuery(surface, view.query) === current,
  );

  const displayName = (view: SavedViewItem) => view.name ?? t("restrictedName");

  function describeMissing(view: SavedViewItem) {
    const named = view.missing.filter((item) => item.value !== null);
    const unnamed = view.missing.length - named.length;
    return [
      ...named.map((item) =>
        t("missingNamed", { kind: t(`kinds.${item.kind}`), value: item.value! }),
      ),
      ...(unnamed > 0 ? [t("missingUnnamed", { count: unnamed })] : []),
    ].join(" ");
  }

  function run(action: () => Promise<SavedViewResult>, done?: string, after?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.success) {
        setError(t(`errors.${result.error}`));
        // Someone else wrote first: show what is there now.
        if (result.error === "changed" || result.error === "notFound") router.refresh();
        return;
      }
      if (done) toast.success(done);
      after?.();
      router.refresh();
    });
  }

  function apply(view: SavedViewItem) {
    setOpen(false);
    router.push(savedViewHref(surface, view.query) as Route);
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    run(
      () => saveViewAction({ surface, name, search: window.location.search, shared: share }),
      t("saved", { name: name.trim() }),
      () => {
        setName("");
        setShare(false);
      },
    );
  }

  function rename(event: React.FormEvent) {
    event.preventDefault();
    if (!renaming) return;
    run(
      () => updateViewAction({ surface, ...renaming }),
      undefined,
      () => setRenaming(null),
    );
  }

  async function remove(view: SavedViewItem) {
    const label = displayName(view);
    if (
      view.shared &&
      !(await confirm({
        tone: "destructive",
        title: t("deleteSharedTitle", { name: label }),
        description: t("deleteSharedDescription"),
        confirmLabel: t("delete"),
      }))
    ) {
      return;
    }
    run(() => deleteViewAction({ surface, id: view.id }), t("deleted", { name: label }));
  }

  function row(view: SavedViewItem) {
    const label = displayName(view);
    const target = { surface, id: view.id, version: view.version };
    if (renaming?.id === view.id) {
      return (
        <li key={view.id}>
          <form onSubmit={rename} className="flex items-center gap-1">
            <Input
              value={renaming.name}
              onChange={(event) => setRenaming({ ...renaming, name: event.target.value })}
              maxLength={MAX_SAVED_VIEW_NAME_LENGTH}
              aria-label={t("renameLabel")}
              className="h-8 min-w-0"
              autoFocus
            />
            <Button type="submit" size="icon-sm" variant="ghost" disabled={pending} aria-label={t("confirmRename")}>
              <Check className="size-4" />
            </Button>
            <Button type="button" size="icon-sm" variant="ghost" onClick={() => setRenaming(null)} aria-label={t("cancel")}>
              <X className="size-4" />
            </Button>
          </form>
        </li>
      );
    }
    return (
      <li key={view.id} className="flex items-start gap-1">
        <button
          type="button"
          onClick={() => apply(view)}
          className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left text-sm text-near-ink outline-none hover:bg-row-wash focus-visible:ring-2 focus-visible:ring-near-ink"
        >
          <span className="flex items-start gap-1.5">
            <span className="min-w-0 break-words">{label}</span>
            {view.isDefault ? (
              <>
                <Star aria-hidden className="mt-0.5 size-3.5 shrink-0 fill-current text-soft-ink" />
                <span className="sr-only">{t("isDefault")}</span>
              </>
            ) : null}
          </span>
          {view.shared ? (
            <span className="block break-words text-xs text-soft-ink">
              {view.mine
                ? t("sharedByYou")
                : t(view.authorGone ? "sharedByFormer" : "sharedBy", { name: view.authorName ?? "" })}
            </span>
          ) : null}
          {view.missing.length > 0 ? (
            <span className="block text-xs text-warning-clay">{t("needsAttention")}</span>
          ) : null}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="icon-sm" variant="ghost" disabled={pending} aria-label={t("actionsFor", { name: label })}>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          {/* Renaming moves focus to its field, not back to the trigger. */}
          <DropdownMenuContent align="end" onCloseAutoFocus={(event) => event.preventDefault()}>
            <DropdownMenuItem
              onSelect={() =>
                run(() => setDefaultViewAction({ surface, id: view.isDefault ? null : view.id }))
              }
            >
              {view.isDefault ? t("unsetDefault") : t("setDefault")}
            </DropdownMenuItem>
            {view.canEdit ? (
              <>
                <DropdownMenuItem
                  onSelect={() => setRenaming({ id: view.id, version: view.version, name: view.name ?? "" })}
                >
                  {t("rename")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() =>
                    run(
                      () => updateViewAction({ ...target, search: window.location.search }),
                      t("updated", { name: label }),
                    )
                  }
                >
                  {t("replaceFilters")}
                </DropdownMenuItem>
              </>
            ) : null}
            <DropdownMenuItem
              onSelect={() =>
                run(
                  () =>
                    duplicateViewAction({
                      surface,
                      id: view.id,
                      name: t("copyName", { name: label }).slice(0, MAX_SAVED_VIEW_NAME_LENGTH),
                    }),
                  t("duplicated"),
                )
              }
            >
              {t("duplicate")}
            </DropdownMenuItem>
            {view.canShare ? (
              <DropdownMenuItem
                onSelect={() => run(() => updateViewAction({ ...target, shared: true }), t("shared", { name: label }))}
              >
                {t("share")}
              </DropdownMenuItem>
            ) : null}
            {view.canUnshare ? (
              <DropdownMenuItem
                onSelect={() => run(() => updateViewAction({ ...target, shared: false }), t("unshared", { name: label }))}
              >
                {t("unshare")}
              </DropdownMenuItem>
            ) : null}
            {view.canDelete ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-destructive" onSelect={() => void remove(view)}>
                  {t("delete")}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </li>
    );
  }

  const list = (items: SavedViewItem[], empty: string) =>
    items.length === 0 ? (
      <p className="text-sm text-soft-ink">{empty}</p>
    ) : (
      <ul className="max-h-64 space-y-0.5 overflow-y-auto">{items.map(row)}</ul>
    );
  const mine = views.filter((view) => view.mine && !view.shared);
  const team = views.filter((view) => view.shared);

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setRenaming(null);
            setError(null);
          }
        }}
      >
        <PopoverTrigger asChild>
          <Button variant="soft" className="h-9 rounded-full">
            <Bookmark className="size-4" />
            {t("trigger")}
            {views.length > 0 ? (
              <span className="rounded-full bg-pure-snow px-1.5 text-[11px] tabular-nums text-soft-ink">
                {views.length}
              </span>
            ) : null}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" collisionPadding={12} className="w-[min(20rem,calc(100vw-1.5rem))] space-y-3">
          <Tabs defaultValue={mine.length === 0 && team.length > 0 ? "team" : "mine"}>
            <TabsList className="w-full">
              <TabsTrigger value="mine">{t("mine")}</TabsTrigger>
              <TabsTrigger value="team">
                <Users aria-hidden className="size-3.5" />
                {t("team")}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="mine">{list(mine, t("empty"))}</TabsContent>
            <TabsContent value="team">{list(team, t("teamEmpty"))}</TabsContent>
          </Tabs>

          <form onSubmit={save} className="space-y-2 border-t border-hairline pt-3">
            <label className="text-xs font-medium text-soft-ink" htmlFor={`saved-view-name-${surface}`}>
              {t("saveCurrent")}
            </label>
            <div className="flex flex-wrap gap-2">
              <Input
                id={`saved-view-name-${surface}`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={MAX_SAVED_VIEW_NAME_LENGTH}
                placeholder={t("namePlaceholder")}
                className="h-8 min-w-0 flex-1"
              />
              <Button type="submit" size="sm" disabled={pending || name.trim().length === 0}>
                {t("save")}
              </Button>
            </div>
            {canShare ? (
              <label className="flex items-center gap-2 text-sm text-near-ink">
                <Checkbox checked={share} onCheckedChange={(next) => setShare(next === true)} />
                {t("shareWithTeam")}
              </label>
            ) : null}
            <p className="text-xs text-soft-ink">{share ? t("sharedHelp") : t("help")}</p>
          </form>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </PopoverContent>
      </Popover>
      {applied ? (
        <p role="status" className="basis-full text-small text-warning-clay">
          {t("appliedNotice", { name: displayName(applied), details: describeMissing(applied) })}
        </p>
      ) : null}
    </>
  );
}
