"use client";

import { useState, useTransition } from "react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Bookmark, Check, Pencil, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { deleteViewAction, renameViewAction, saveViewAction } from "./actions";
import {
  MAX_SAVED_VIEW_NAME_LENGTH,
  savedViewHref,
  type SavedViewItem,
  type SavedViewSurface,
} from "./shared";
import { toast } from "@/lib/notification-island/toast";

/**
 * "Views" menu for the candidates directory and the pipeline: apply, save the
 * current filters, rename and delete the member's own saved views. The
 * filters live in the URL, so saving reads the address bar at click time
 * (the list mirrors its filters there as they change).
 */
export function SavedViewsMenu({
  surface,
  views,
}: {
  surface: SavedViewSurface;
  views: readonly SavedViewItem[];
}) {
  const t = useTranslations("features.savedViews");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function apply(view: SavedViewItem) {
    setOpen(false);
    router.push(savedViewHref(surface, view.query) as Route);
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await saveViewAction({
        surface,
        name,
        search: window.location.search,
      });
      if (!result.success) {
        setError(result.error);
        return;
      }
      setName("");
      toast.success(t("saved", { name: result.view.name }));
      router.refresh();
    });
  }

  function rename(event: React.FormEvent) {
    event.preventDefault();
    if (!renaming) return;
    setError(null);
    startTransition(async () => {
      const result = await renameViewAction(renaming);
      if (!result.success) {
        setError(result.error);
        return;
      }
      setRenaming(null);
      router.refresh();
    });
  }

  function remove(view: SavedViewItem) {
    setError(null);
    startTransition(async () => {
      const result = await deleteViewAction(view.id);
      if (!result.success) {
        setError(result.error);
        return;
      }
      toast.success(t("deleted", { name: view.name }));
      router.refresh();
    });
  }

  return (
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
      <PopoverContent align="start" className="w-80 space-y-3">
        {views.length === 0 ? (
          <p className="text-sm text-soft-ink">{t("empty")}</p>
        ) : (
          <ul className="space-y-0.5">
            {views.map((view) => (
              <li key={view.id} className="flex items-center gap-1">
                {renaming?.id === view.id ? (
                  <form onSubmit={rename} className="flex min-w-0 flex-1 items-center gap-1">
                    <Input
                      value={renaming.name}
                      onChange={(event) => setRenaming({ id: view.id, name: event.target.value })}
                      maxLength={MAX_SAVED_VIEW_NAME_LENGTH}
                      aria-label={t("renameLabel")}
                      className="h-8"
                      autoFocus
                    />
                    <Button type="submit" size="icon-sm" variant="ghost" disabled={pending} aria-label={t("confirmRename")}>
                      <Check className="size-4" />
                    </Button>
                    <Button type="button" size="icon-sm" variant="ghost" onClick={() => setRenaming(null)} aria-label={t("cancel")}>
                      <X className="size-4" />
                    </Button>
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => apply(view)}
                      className="min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-left text-sm text-near-ink outline-none hover:bg-row-wash focus-visible:ring-2 focus-visible:ring-near-ink"
                    >
                      {view.name}
                    </button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => setRenaming({ id: view.id, name: view.name })}
                      aria-label={t("renameView", { name: view.name })}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => remove(view)}
                      aria-label={t("deleteView", { name: view.name })}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}

        <form onSubmit={save} className="space-y-2 border-t border-hairline pt-3">
          <label className="text-xs font-medium text-soft-ink" htmlFor={`saved-view-name-${surface}`}>
            {t("saveCurrent")}
          </label>
          <div className="flex gap-2">
            <Input
              id={`saved-view-name-${surface}`}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={MAX_SAVED_VIEW_NAME_LENGTH}
              placeholder={t("namePlaceholder")}
              className="h-8"
            />
            <Button
              type="submit"
              size="sm"
              disabled={pending || name.trim().length === 0}
            >
              {t("save")}
            </Button>
          </div>
          <p className="text-xs text-soft-ink">{t("help")}</p>
        </form>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
