import type { Route } from "next";

import { confirmLeave } from "@/components/focus-mode/useUnsavedChangesGuard";

import { revealSetting, whenOverlaysClose } from "./reveal-setting";

/**
 * Opens a setting from search. Leaving a page with unsaved work asks first;
 * moving within the page does not. Resolves false when the person stays.
 */
export async function goToSetting(push: (href: Route) => void, href: Route): Promise<boolean> {
  await whenOverlaysClose();
  const url = new URL(href, window.location.href);
  if (url.pathname !== window.location.pathname) {
    if (!(await confirmLeave())) return false;
    push(href);
  } else {
    window.history.replaceState(null, "", url);
  }
  revealSetting(url.pathname, url.hash.slice(1));
  return true;
}
