import type { Route } from "next";
import {
  BarChart3,
  Bookmark,
  Briefcase,
  CalendarDays,
  ClipboardCheck,
  FileSignature,
  FileText,
  Globe,
  Home,
  Inbox,
  KanbanSquare,
  ListTodo,
  NotebookTabs,
  Settings,
  UserRound,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";

import type { Permission } from "@/features/workspaces/permissions";

export type NavBadge = "inbox" | "tasks";

export type NavItem = {
  messageKey: string;
  href: Route;
  icon: LucideIcon;
  exact?: boolean;
  badge?: NavBadge;
  /** When set, the item is hidden unless the viewer holds this permission. */
  requiredPermission?: Permission | Permission[];
  hintKey?: string;
  /**
   * The page at exactly this href has no heading of its own, so the shell
   * renders the label as the page title (see ShellPageHeading).
   */
  shellTitle?: boolean;
  /**
   * Query parameters that make this item inactive. The review queue is a view
   * of the Candidates page, so Candidates yields to it.
   */
  inactiveWhenQuery?: Record<string, string>;
  /** Sub-navigation. A parent with children is a group pill, not a page. */
  children?: NavItem[];
};

/** A primary pill resolved against the viewer's permissions. */
export type ResolvedNavGroup = {
  item: NavItem;
  /** Where the pill goes: the first permitted child (or the item itself). */
  href: Route;
  /** Permitted sub-nav entries; empty for single destinations. */
  children: NavItem[];
};

/**
 * PRIMARY NAV , the header pills (DESIGN.md , Layout language).
 *
 * Pills are *groups*: each carries `children` that become the sub-nav row under
 * the header. A group pill links to its first permitted child, is hidden when
 * the viewer may open none of them, and reads as active when any child is.
 * Home and Reports are single destinations (no children).
 */
export const primaryNav: NavItem[] = [
  { messageKey: "home", href: "/dashboard", icon: Home, exact: true },
  {
    messageKey: "hiring",
    href: "/dashboard/jobs",
    icon: Briefcase,
    // Jobs first: it works out of the box. Inbox needs a mailbox connected
    // first, so it sits last.
    children: [
      {
        messageKey: "jobs",
        href: "/dashboard/jobs",
        icon: Briefcase,
        requiredPermission: "jobs:view",
      },
      {
        messageKey: "pipeline",
        shellTitle: true,
        href: "/dashboard/pipeline",
        icon: KanbanSquare,
        requiredPermission: "candidates:view",
      },
      {
        messageKey: "offers",
        href: "/dashboard/offers",
        icon: FileSignature,
        requiredPermission: ["offers:manage", "offers:decide", "offers:approve"],
      },
      {
        messageKey: "inbox",
        shellTitle: true,
        href: "/dashboard/inbox",
        icon: Inbox,
        badge: "inbox",
        requiredPermission: "candidates:view",
      },
    ],
  },
  {
    messageKey: "people",
    href: "/dashboard/candidates",
    icon: Users,
    children: [
      {
        messageKey: "candidates",
        href: "/dashboard/candidates",
        icon: Users,
        requiredPermission: "candidates:view",
        inactiveWhenQuery: { queue: "review" },
      },
      {
        messageKey: "talentPool",
        shellTitle: true,
        href: "/dashboard/talent-pool",
        icon: Bookmark,
        requiredPermission: "candidates:view",
      },
      {
        messageKey: "team",
        href: "/people" as Route,
        icon: UserRound,
        requiredPermission: "members:read",
      },
    ],
  },
  {
    messageKey: "work",
    href: "/dashboard/tasks",
    icon: ListTodo,
    children: [
      {
        messageKey: "tasks",
        href: "/dashboard/tasks",
        icon: ListTodo,
        badge: "tasks",
        requiredPermission: "tasks:read",
      },
      {
        messageKey: "reviewQueue",
        href: "/dashboard/candidates?queue=review" as Route,
        icon: ClipboardCheck,
        requiredPermission: "candidates:view",
      },
      {
        messageKey: "calendar",
        shellTitle: true,
        href: "/dashboard/calendars",
        icon: CalendarDays,
        requiredPermission: ["interviews:manage", "interviews:feedback"],
      },
    ],
  },
  {
    messageKey: "reports",
    href: "/dashboard/reports",
    icon: BarChart3,
    requiredPermission: "reports:read",
  },
];

/** The "More" pill: a flat grid of occasional, set-up surfaces. */
export const moreNav: NavItem[] = [
  {
    messageKey: "careerPage",
    href: "/dashboard/career-page",
    icon: Globe,
    requiredPermission: "settings:edit",
    hintKey: "careerPageHint",
  },
  {
    messageKey: "templates",
    shellTitle: true,
    href: "/dashboard/templates",
    icon: FileText,
    requiredPermission: "templates:manage",
    hintKey: "templatesHint",
  },
  {
    messageKey: "automations",
    href: "/dashboard/automations" as Route,
    icon: Workflow,
    requiredPermission: "automations:manage",
    hintKey: "automationsHint",
  },
  {
    messageKey: "documents",
    href: "/dashboard/documents" as Route,
    icon: NotebookTabs,
    requiredPermission: ["documents:read", "templates:manage"],
    hintKey: "documentsHint",
  },
];

/** Settings is rail chrome pinned to the bottom, not a primary destination. */
export const settingsNav: NavItem = {
  messageKey: "settings",
  href: "/settings",
  icon: Settings,
  requiredPermission: ["settings:edit", "dsar:manage", "interviews:manage"],
};

function queryMatches(params: URLSearchParams, expected: Record<string, string>) {
  return Object.entries(expected).every(([key, value]) => params.get(key) === value);
}

export function isNavActive(
  pathname: string,
  item: NavItem,
  searchParams: URLSearchParams = new URLSearchParams(),
): boolean {
  if (item.children?.length) {
    return item.children.some((child) => isNavActive(pathname, child, searchParams));
  }
  if (item.inactiveWhenQuery && queryMatches(searchParams, item.inactiveWhenQuery)) return false;
  // An href with a query is a view of a page: it is active only on that view.
  const [path, query] = item.href.split("?");
  if (query) {
    return pathname === path && queryMatches(searchParams, Object.fromEntries(new URLSearchParams(query)));
  }
  if (item.exact) return pathname === item.href;
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

export function hasNavPermission(item: NavItem, permissions: Permission[]) {
  if (!item.requiredPermission) return true;
  return Array.isArray(item.requiredPermission)
    ? item.requiredPermission.some((permission) =>
        permissions.includes(permission),
      )
    : permissions.includes(item.requiredPermission);
}

/**
 * Primary pills the viewer may use. Groups collapse to their first permitted
 * child and disappear when none is permitted.
 */
export function resolvePrimaryNav(
  permissions: Permission[],
): ResolvedNavGroup[] {
  const groups: ResolvedNavGroup[] = [];
  for (const item of primaryNav) {
    if (item.children) {
      const children = item.children.filter((child) =>
        hasNavPermission(child, permissions),
      );
      if (children.length === 0) continue;
      groups.push({ item, href: children[0].href, children });
    } else if (hasNavPermission(item, permissions)) {
      groups.push({ item, href: item.href, children: [] });
    }
  }
  return groups;
}

/**
 * The phone's bottom bar: the same pills in the same order, except that what
 * does not fit (Reports) joins the "More" surfaces and Settings in its sheet.
 */
export function resolveMobileNav(permissions: Permission[]): {
  tabs: ResolvedNavGroup[];
  more: NavItem[];
} {
  const groups = resolvePrimaryNav(permissions);
  const tabs = groups.filter((group) => group.item.messageKey !== "reports");
  const more = [
    ...groups.filter((group) => !tabs.includes(group)).map((group) => group.item),
    ...[...moreNav, settingsNav].filter((item) => hasNavPermission(item, permissions)),
  ];
  return { tabs, more };
}

/** Pending items behind a pill or tab: the sum of what its pages badge. */
export function navBadgeCount(group: ResolvedNavGroup, counts: Record<NavBadge, number>) {
  const sources = group.children.length > 0 ? group.children : [group.item];
  return sources.reduce((sum, item) => sum + (item.badge ? counts[item.badge] : 0), 0);
}

/** Flat list of leaf destinations for lookups (command menu, permission matrix). */
export function allNavItems(): NavItem[] {
  return [
    ...primaryNav.flatMap((item) => item.children ?? [item]),
    ...moreNav,
    settingsNav,
  ];
}
