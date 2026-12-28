"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { usePathname, useSearchParams } from "next/navigation";
import {
  ChevronDown,
  LayoutGrid,
  Search,
  Settings,
} from "lucide-react";
import { LayoutGroup, motion, useReducedMotion } from "motion/react";

import {
  COMMAND_MENU_TRIGGER_ID,
  CommandMenu,
} from "@/components/dashboard/CommandMenuLoader";
import { NotificationIsland } from "@/components/dashboard/NotificationIsland";
import { NotificationsBell } from "@/components/dashboard/NotificationsBell";
import { QuickCreateButton, canQuickCreate } from "@/components/dashboard/QuickCreateMenu";
import { GlobalShortcuts } from "@/components/dashboard/shortcuts";
import { NavCount } from "@/components/dashboard/NavCount";
import { NavTiles } from "@/components/dashboard/NavTiles";
import { SubNav } from "@/components/dashboard/SubNav";
import { useDeferred } from "@/components/dashboard/use-deferred";
import { useOverflowFade } from "@/components/dashboard/use-overflow-fade";
import { useStickyBar } from "@/components/dashboard/StickyBarContext";
import { UserMenu } from "@/components/dashboard/UserMenu";
import { WorkspaceSwitcher } from "@/components/dashboard/WorkspaceSwitcher";
import { headerRoundButton } from "@/components/dashboard/header-styles";
import {
  hasNavPermission,
  isNavActive,
  moreNav,
  navBadgeCount,
  resolvePrimaryNav,
  settingsNav,
  type NavItem,
  type ResolvedNavGroup,
} from "@/components/dashboard/nav-items";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  InviteTeammatesSheet,
  type AssignableRole,
} from "@/features/workspaces/InviteTeammatesSheet";
import type { NotificationItem } from "@/features/notifications/data";
import type {
  SidebarBranding,
  WorkspaceOption,
} from "@/features/workspaces/data";
import type { Permission } from "@/features/workspaces/permissions";
import { spring } from "@/lib/motion";
import { cn } from "@/lib/utils";


type AppHeaderProps = {
  user: {
    name: string;
    email: string;
    image: string | null;
  };
  /** Streams in after the frame; the profile link waits for it. */
  username: Promise<string | null>;
  role: string;
  workspace: { id: string; name: string; logoUrl: string | null };
  workspaceOptions: WorkspaceOption[];
  feed: Promise<{ items: NotificationItem[]; unread: number } | null>;
  userPermissions: Permission[];
  inboxCount: Promise<number | null>;
  taskDueCount: Promise<number | null>;
  sidebarLogo: SidebarBranding;
  assignableRoles: AssignableRole[];
  /** When true, show a one-time demo notice in the floating island. */
  demoMode?: boolean;
  /** Running Harly version (runtime), shown in the account menu. */
  version?: string | null;
};

function formatRole(role: string) {
  return role.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * The Deel-style header (DESIGN.md , Layout language): a lime-washed band with
 * the workspace switcher on the left, pill tabs in the middle and round icon
 * buttons on the right, with the active group's sub-nav underneath. It replaces
 * the icon rail + top bar. Sticky; gains a blur and hairline once scrolled, and
 * collapses away while a page's own sticky bar (candidate header) is pinned.
 * Below `md` the pills give way to `MobileTabBar` at the bottom.
 */
export function AppHeader({
  user,
  role,
  workspace,
  workspaceOptions,
  username,
  feed,
  userPermissions,
  inboxCount,
  taskDueCount,
  sidebarLogo,
  assignableRoles,
  demoMode = false,
  version = null,
}: AppHeaderProps) {
  const t = useTranslations("shell.nav");
  const roleText = useTranslations("shell.userMenu");
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { stickyBarVisible } = useStickyBar();
  const [commandOpen, setCommandOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const notices = useDeferred(feed);
  const ownUsername = useDeferred(username) ?? null;
  const counts = { inbox: useDeferred(inboxCount) ?? 0, tasks: useDeferred(taskDueCount) ?? 0 };
  const pillRow = useRef<HTMLElement>(null);
  useOverflowFade(pillRow, pathname);
  const groups = resolvePrimaryNav(userPermissions);
  const moreItems = moreNav.filter((item) =>
    hasNavPermission(item, userPermissions),
  );
  const moreActive = moreItems.some((item) => isNavActive(pathname, item, searchParams));
  const activeGroup = groups.find((group) => isNavActive(pathname, group.item, searchParams));
  const subNavItems =
    activeGroup && activeGroup.children.length > 1 ? activeGroup.children : null;

  const canSettings = hasNavPermission(settingsNav, userPermissions);
  const settingsActive = isNavActive(pathname, settingsNav, searchParams);
  const canInvite = userPermissions.includes("members:invite");

  // `bordered` = square mark + name; `full` = the uploaded wordmark alone.
  const markUrl =
    sidebarLogo.style === "bordered"
      ? (sidebarLogo.lightUrl ?? workspace.logoUrl)
      : workspace.logoUrl;
  const wordmark =
    sidebarLogo.style === "full" && sidebarLogo.lightUrl
      ? { lightUrl: sidebarLogo.lightUrl, darkUrl: sidebarLogo.darkUrl }
      : null;

  return (
    <div
      data-shell-header
      data-shell-chrome
      className={cn(
        // A short window (a phone on its side) keeps its height for the page.
        "sticky top-0 z-30 grid [@media(max-height:500px)]:static transition-[grid-template-rows] duration-[var(--motion-slow)] ease-out",
        stickyBarVisible ? "grid-rows-[0fr]" : "grid-rows-[1fr]",
      )}
    >
      <header
        data-scrolled={scrolled || undefined}
        className={cn(
          "min-h-0 overflow-hidden border-b border-transparent transition-[background-color,border-color,backdrop-filter] duration-[var(--motion-base)] ease-out",
          "bg-transparent",
          "data-[scrolled]:border-hairline data-[scrolled]:bg-warm-paper/85 data-[scrolled]:bg-none data-[scrolled]:backdrop-blur-md",
          stickyBarVisible && "pointer-events-none",
        )}
      >
        {/* Equal 1fr side columns put the pills on the true centre line; with
            `auto` sides they drifted left because the action cluster is wider
            than the logo. */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 px-3 md:gap-x-4 xl:h-16 xl:grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] md:px-5">
          <div className="flex h-14 items-center xl:h-16">
            <WorkspaceSwitcher
              workspace={workspace}
              workspaceOptions={workspaceOptions}
              subtitle={roleText.has(`roles.${role}`) ? roleText(`roles.${role}`) : formatRole(role)}
              markUrl={markUrl}
              wordmark={wordmark}
            />
          </div>

          {/* Below xl: its own scrollable row under the logo/actions row (the six
              pills do not fit beside the actions at tablet widths and used to
              run under the create button). lg and up: centred between the
              switcher and the actions. */}
          <nav
            ref={pillRow}
            aria-label={t("main")}
            className="scrollbar-hide col-span-3 row-start-2 -mx-3 overflow-x-auto px-3 py-1 max-md:hidden xl:col-span-1 xl:col-start-2 xl:row-start-1 xl:mx-0 xl:px-1"
          >
            <LayoutGroup id="header-pills">
              <ul className="flex w-max items-center gap-1 xl:mx-auto">
                {groups.map((group) => (
                  <li key={group.item.messageKey}>
                    <NavPill
                      group={group}
                      active={group === activeGroup}
                      counts={counts}
                    />
                  </li>
                ))}
                {moreItems.length > 0 ? (
                  <li>
                    <MorePill items={moreItems} active={moreActive} />
                  </li>
                ) : null}
              </ul>
            </LayoutGroup>
          </nav>

          <div className="col-start-3 row-start-1 flex h-14 items-center justify-end gap-1.5 md:gap-2 xl:h-16">
            <QuickCreateButton
              userPermissions={userPermissions}
              onInvite={canInvite ? () => setInviteOpen(true) : undefined}
              open={createOpen}
              onOpenChange={setCreateOpen}
            />
            <SearchButton onClick={() => setCommandOpen(true)} />
            {canSettings ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link
                    href={settingsNav.href}
                    aria-label={t("settings")}
                    aria-current={settingsActive ? "page" : undefined}
                    className={cn(
                      headerRoundButton,
                      "max-md:hidden",
                      settingsActive && "bg-pure-snow text-near-ink",
                    )}
                  >
                    <Settings className="size-[18px]" strokeWidth={1.8} />
                  </Link>
                </TooltipTrigger>
                <TooltipContent>{t("settings")}</TooltipContent>
              </Tooltip>
            ) : null}
            <NotificationsBell feed={notices} />
            <UserMenu
              user={{ ...user, username: ownUsername }}
              role={role}
              workspace={workspace}
              workspaceOptions={demoMode ? [] : workspaceOptions}
              demoMode={demoMode}
              version={version}
              canManageSettings={canSettings}
              onInvite={canInvite ? () => setInviteOpen(true) : undefined}
            />
          </div>
        </div>

        {subNavItems && activeGroup ? (
          <SubNav
            label={t(activeGroup.item.messageKey)}
            icon={activeGroup.item.icon}
            items={subNavItems}
            pathname={pathname}
            counts={counts}
          />
        ) : null}
      </header>

      {/* Toast-like island: floats just under the band, nothing when idle. */}
      {/* Status island: bottom-centre, the same dark pill as toasts (one
          notification surface). Fixed, so it never collides with the sub-nav. */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(1.25rem+var(--tabbar-offset))] z-[60] flex justify-center px-4">
        <div className="pointer-events-auto max-w-full">
          <NotificationIsland demoMode={demoMode} />
        </div>
      </div>

      <GlobalShortcuts
        userPermissions={userPermissions}
        canCreate={canQuickCreate(userPermissions, canInvite)}
        onOpenSearch={() => setCommandOpen(true)}
        onOpenCreate={() => setCreateOpen(true)}
      />
      <CommandMenu
        open={commandOpen}
        onOpenChange={setCommandOpen}
        userPermissions={userPermissions}
        workspaceId={workspace.id}
        isOwner={role === "owner"}
        isDemo={demoMode}
      />
      {canInvite ? (
        <InviteTeammatesSheet
          assignableRoles={assignableRoles}
          open={inviteOpen}
          onOpenChange={setInviteOpen}
        />
      ) : null}
    </div>
  );
}

const pillBase =
  "relative inline-flex h-9 shrink-0 items-center gap-2 rounded-full px-3.5 text-[14px] font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink";

/** White pill that glides between tabs; a plain fade when motion is reduced. */
function ActivePillBackdrop() {
  const reduceMotion = useReducedMotion();
  return (
    <motion.span
      layoutId="header-active-pill"
      aria-hidden="true"
      transition={reduceMotion ? { duration: 0 } : spring.pill}
      className="absolute inset-0 rounded-full bg-pure-snow shadow-[var(--shadow-card)] dark:bg-soft-kraft"
    />
  );
}

function NavPill({
  group,
  active,
  counts,
}: {
  group: ResolvedNavGroup;
  active: boolean;
  counts: { inbox: number; tasks: number };
}) {
  const t = useTranslations("shell.nav");
  const { item } = group;
  const Icon = item.icon;
  return (
    <Link
      href={group.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        pillBase,
        active ? "text-near-ink" : "text-soft-ink hover:text-near-ink hover:bg-pure-snow/50",
      )}
    >
      {active ? <ActivePillBackdrop /> : null}
      <Icon className="relative size-[18px] shrink-0" strokeWidth={1.8} />
      <span className="relative">{t(item.messageKey)}</span>
      <NavCount count={navBadgeCount(group, counts)} />
    </Link>
  );
}

/** "More": a grid of icon tiles for the occasional, set-up surfaces. */
function MorePill({ items, active }: { items: NavItem[]; active: boolean }) {
  const t = useTranslations("shell.nav");
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          pillBase,
          active || open
            ? "text-near-ink"
            : "text-soft-ink hover:bg-pure-snow/50 hover:text-near-ink",
          open && !active && "bg-pure-snow/70",
        )}
      >
        {active ? <ActivePillBackdrop /> : null}
        <LayoutGrid className="relative size-[18px] shrink-0" strokeWidth={1.8} />
        <span className="relative">{t("more")}</span>
        <ChevronDown
          className={cn(
            "relative size-3.5 shrink-0 transition-transform duration-150 ease-out",
            open && "rotate-180",
          )}
          strokeWidth={2}
        />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-[min(92vw,344px)] rounded-[var(--radius-card)] border-0 p-3 shadow-[var(--shadow-float)]"
      >
        <NavTiles items={items} columns={Math.min(items.length, 4)} onNavigate={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** Round search button; from `xl` it widens to show the ⌘K hint pill. */
function SearchButton({ onClick }: { onClick: () => void }) {
  const t = useTranslations("shell.nav");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          id={COMMAND_MENU_TRIGGER_ID}
          type="button"
          onClick={onClick}
          aria-label={t("search")}
          aria-keyshortcuts="Meta+K Control+K /"
          className={cn(
            headerRoundButton,
            "xl:w-auto xl:gap-2 xl:pl-3 xl:pr-1.5",
          )}
        >
          <Search className="size-[18px]" strokeWidth={1.8} />
          <kbd aria-hidden="true" className="font-chrome hidden rounded-full bg-near-ink/[0.07] px-2 py-0.5 text-[11.5px] text-soft-ink xl:inline-block">
            ⌘K
          </kbd>
        </button>
      </TooltipTrigger>
      <TooltipContent className="flex items-center gap-2 xl:hidden">
        {t("search")}
        <kbd className="font-chrome text-[11px] text-quiet-mist">⌘K</kbd>
        <kbd className="font-chrome text-[11px] text-quiet-mist">/</kbd>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Wears Harly's own mark, not a generic sparkle. Round like its neighbours;
 * when open it flips to ink + a close glyph so it reads as the panel's toggle.
 * Hidden entirely when AI isn't configured, rather than shown disabled.
 */
