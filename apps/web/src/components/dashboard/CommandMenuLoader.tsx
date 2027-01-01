"use client";

import { useEffect, useState, type ComponentProps, type ComponentType } from "react";
import { useTranslations } from "next-intl";

import { toast } from "@/lib/notification-island/toast";
import { recentsViewerAction } from "@/features/search/actions";
import { browserLocalStorage, purgeRecentsNotOwnedBy } from "@/features/search/recents";

import type { CommandMenu as Palette } from "./CommandMenu";

/** Id of the header button that opens the palette; focus returns here on close. */
export const COMMAND_MENU_TRIGGER_ID = "command-menu-trigger";

/** Set once this page load has purged other users' recents. */
let recentsPurgedThisLoad = false;

/**
 * What every dashboard page needs of the ⌘K palette: the shortcut and the purge
 * of another user's recents. The palette itself is downloaded when first opened.
 */
export function CommandMenu(props: ComponentProps<typeof Palette>) {
  const { open, onOpenChange } = props;
  const t = useTranslations("shell.commandMenu");
  const [Loaded, setLoaded] = useState<ComponentType<ComponentProps<typeof Palette>> | null>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        onOpenChange(!open);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  // On app start, drop recents that belong to another user, so a session that ended
  // without signing out leaves nothing readable behind. Retried until it succeeds.
  useEffect(() => {
    if (recentsPurgedThisLoad) return;
    let cancelled = false;
    recentsViewerAction()
      .then((result) => {
        if (cancelled || !result.ok || recentsPurgedThisLoad) return;
        recentsPurgedThisLoad = true;
        purgeRecentsNotOwnedBy(browserLocalStorage(), result.userId);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const failed = t("loadFailed");
  useEffect(() => {
    if (!open || Loaded) return;
    import("./CommandMenu")
      .then((module) => setLoaded(() => module.CommandMenu))
      .catch(() => {
        // Offline, or a new version was deployed: closing lets ⌘K try again.
        toast.error(failed);
        onOpenChange(false);
      });
  }, [open, Loaded, onOpenChange, failed]);

  return Loaded ? <Loaded {...props} /> : null;
}
