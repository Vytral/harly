import type { KeyboardEvent } from "react";

import { isTypingTarget } from "@/components/dashboard/shortcuts/matcher";
import { SHORTCUTS } from "@/components/dashboard/shortcuts/catalog";

/**
 * `f` on a focused row or card. It is handled on the element, ahead of the
 * page-wide `f` that focuses the search, which skips a prevented event.
 */
export function onFollowUpKey(event: KeyboardEvent, open: () => void): void {
  if (event.key !== SHORTCUTS["tasks.followUp"].keys) return;
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
  if (isTypingTarget(event.target as EventTarget)) return;
  event.preventDefault();
  open();
}
