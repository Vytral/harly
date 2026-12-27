/**
 * Single source of truth for every keyboard shortcut. `useShortcut(id, …)`
 * reads its keys from here and the "Keyboard shortcuts" dialog renders this
 * list, so what is documented and what is bound can never drift apart.
 */

export type ShortcutGroup =
  | "General"
  | "Go to"
  | "Candidate page"
  | "Inbox"
  | "List"
  | "Review"
  | "Tasks"
  | "Settings";

export type ShortcutDef = {
  /**
   * Space-separated sequence, matched on KeyboardEvent.key ("g h", "?").
   * "mod+s" is a chord: ⌘ on macOS, Ctrl elsewhere, live while typing too.
   */
  keys: string;
  group: ShortcutGroup;
};

export const SHORTCUTS = {
  "help.open": { keys: "?", group: "General" },
  "search.open": { keys: "/", group: "General" },
  "create.open": { keys: "c", group: "General" },

  "go.home": { keys: "g h", group: "Go to" },
  "go.candidates": { keys: "g c", group: "Go to" },
  "go.pipeline": { keys: "g p", group: "Go to" },
  "go.jobs": { keys: "g j", group: "Go to" },
  "go.tasks": { keys: "g t", group: "Go to" },
  "go.review": { keys: "g r", group: "Go to" },

  "candidate.next": { keys: "j", group: "Candidate page" },
  "candidate.prev": { keys: "k", group: "Candidate page" },
  "candidate.move": { keys: "m", group: "Candidate page" },
  "candidate.reject": { keys: "r", group: "Candidate page" },
  "candidate.evaluate": { keys: "e", group: "Candidate page" },
  "candidate.schedule": { keys: "s", group: "Candidate page" },
  "candidate.followUp": { keys: "f", group: "Candidate page" },

  "inbox.next": { keys: "j", group: "Inbox" },
  "inbox.prev": { keys: "k", group: "Inbox" },
  "inbox.reply": { keys: "r", group: "Inbox" },
  "inbox.archive": { keys: "e", group: "Inbox" },

  "list.next": { keys: "j", group: "List" },
  "list.prev": { keys: "k", group: "List" },
  "list.open": { keys: "o", group: "List" },
  "list.select": { keys: "x", group: "List" },
  "list.search": { keys: "f", group: "List" },

  "review.next": { keys: "j", group: "Review" },
  "review.prev": { keys: "k", group: "Review" },
  "review.advance": { keys: "a", group: "Review" },
  "review.move": { keys: "m", group: "Review" },
  "review.reject": { keys: "r", group: "Review" },
  "review.scorecard": { keys: "e", group: "Review" },
  "review.rate1": { keys: "1", group: "Review" },
  "review.rate2": { keys: "2", group: "Review" },
  "review.rate3": { keys: "3", group: "Review" },
  "review.schedule": { keys: "s", group: "Review" },
  "review.followUp": { keys: "f", group: "Review" },
  "review.undo": { keys: "u", group: "Review" },
  "review.profile": { keys: ".", group: "Review" },
  "review.exit": { keys: "Escape", group: "Review" },

  // On a focused row or card, where it wins over `list.search`: see features/tasks/follow-up-key.
  "tasks.followUp": { keys: "f", group: "Tasks" },

  "form.save": { keys: "mod+s", group: "Settings" },
} as const satisfies Record<string, ShortcutDef>;

export type ShortcutId = keyof typeof SHORTCUTS;

export const GROUP_ORDER: readonly ShortcutGroup[] = [
  "General",
  "Go to",
  "Candidate page",
  "Inbox",
  "List",
  "Review",
  "Tasks",
  "Settings",
];

/**
 * Groups whose screens adopt the catalog over time: the help dialog lists their
 * entries only while something on the page binds them.
 */
export const LISTED_WHEN_BOUND: ReadonlySet<ShortcutGroup> = new Set(["List", "Review", "Tasks", "Settings"]);

/** Reserved by the app; a catalog entry must never reuse these. */
export const RESERVED_CHORDS = ["⌘K", "⌘J"] as const;

export function shortcutKeys(id: ShortcutId): string[] {
  return SHORTCUTS[id].keys.split(" ");
}

/** Display form of one key ("g" -> "G", "?" stays). */
export function displayKey(key: string): string {
  if (key.startsWith("mod+")) return `⌘${displayKey(key.slice(4))}`;
  return key.length === 1 ? key.toUpperCase() : key;
}

/** "Move to Screening · M": a tooltip/title string that carries the hint. */
export function withHint(label: string, id: ShortcutId): string {
  return `${label} · ${shortcutKeys(id).map(displayKey).join(" ")}`;
}

/** ARIA value for `aria-keyshortcuts` ("G H" is not valid; sequences use a space). */
export function ariaKeys(id: ShortcutId): string {
  const [first = "", ...rest] = shortcutKeys(id);
  if (first.startsWith("mod+")) {
    const key = displayKey(first.slice(4));
    return `Meta+${key} Control+${key}`;
  }
  return [first, ...rest].map(displayKey).join(" ");
}
