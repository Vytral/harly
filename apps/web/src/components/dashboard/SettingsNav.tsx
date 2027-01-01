"use client";

import type { Route } from "next";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowUpRightIcon,
  BellIcon,
  GlobeIcon,
  LayoutTemplateIcon,
  ScrollTextIcon,
  BadgeCheckIcon,
  BotIcon,
  Building2Icon,
  ChevronsUpDownIcon,
  ClipboardCheckIcon,
  CodeIcon,
  DownloadIcon,
  IdCardIcon,
  MailIcon,
  PencilIcon,
  PlugIcon,
  ShieldIcon,
  TerminalSquareIcon,
  UsersIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/ui/PageHeader";
import { SidePanel } from "@/components/ui/side-panel";
import { SettingsSearch } from "@/features/settings/SettingsSearch";
import { goToSetting } from "@/features/settings/go-to-setting";
import { revealSetting } from "@/features/settings/reveal-setting";
import {
  SETTINGS_ENTRIES,
  SETTINGS_SECTION_LABELS,
  settingsViewer,
  visibleSettings,
  type SettingsEntry,
} from "@/features/settings/settings-index";
import type { Permission } from "@/features/workspaces/permissions";

type SettingsSection = {
  href: Route;
  hint: string;
  icon: React.ComponentType<{ className?: string }>;
  /** Opens outside settings, and says so with an arrow. */
  leaves?: boolean;
};

type SettingsGroup = { label: string; sections: SettingsSection[] };

const groups: SettingsGroup[] = [
  {
    label: "workspaceGroup",
    sections: [
      { href: "/settings" as Route, hint: "companyHint", icon: Building2Icon },
      { href: "/settings/members" as Route, hint: "membersHint", icon: UsersIcon },
      { href: "/dashboard/career-page" as Route, hint: "careersHint", icon: GlobeIcon, leaves: true },
    ],
  },
  {
    label: "hiringGroup",
    sections: [
      { href: "/settings/hiring" as Route, hint: "hiringHint", icon: ClipboardCheckIcon },
      { href: "/dashboard/templates" as Route, hint: "templatesHint", icon: LayoutTemplateIcon, leaves: true },
      { href: "/settings/signature" as Route, hint: "signatureHint", icon: PencilIcon },
    ],
  },
  {
    label: "communicationGroup",
    sections: [
      { href: "/settings/email" as Route, hint: "emailHint", icon: MailIcon },
      { href: "/settings/email/log" as Route, hint: "emailLogHint", icon: ScrollTextIcon },
      { href: "/settings/notifications" as Route, hint: "notificationsHint", icon: BellIcon },
    ],
  },
  {
    label: "candidatesGroup",
    sections: [
      { href: "/settings/portal" as Route, hint: "portalHint", icon: IdCardIcon },
      { href: "/settings/legal" as Route, hint: "legalHint", icon: BadgeCheckIcon },
    ],
  },
  {
    label: "connectionsGroup",
    sections: [
      { href: "/settings/integrations" as Route, hint: "integrationsHint", icon: PlugIcon },
      { href: "/settings/ai" as Route, hint: "aiHint", icon: BotIcon },
      { href: "/settings/ai-agents" as Route, hint: "agentsHint", icon: TerminalSquareIcon },
      { href: "/settings/developers" as Route, hint: "developersHint", icon: CodeIcon },
    ],
  },
  {
    label: "systemGroup",
    sections: [
      { href: "/settings/security" as Route, hint: "securityHint", icon: ShieldIcon },
      { href: "/settings/updates" as Route, hint: "updatesHint", icon: DownloadIcon },
    ],
  },
];

const sectionLabel = (section: SettingsSection) => SETTINGS_SECTION_LABELS[section.href]!;

/** The grouped sections: links in the rail, buttons in the panel, which must close before leaving. */
function SectionList({
  deniedHrefs,
  onNavigate,
}: {
  deniedHrefs: string[];
  onNavigate?: (href: Route) => void;
}) {
  const t = useTranslations("shell.settingsNav");
  const pathname = usePathname();
  const current = activeSection(pathname);

  return (
    <nav aria-label={t("settings")}>
      {groups.map((group) => {
        const sections = group.sections.filter((section) => !deniedHrefs.includes(section.href));
        if (sections.length === 0) return null;
        return (
          <div key={group.label} className="mb-2">
            <p className="type-col-head px-2.5 pb-1 pt-2">{t(group.label)}</p>
            {sections.map((section) => {
              const active = current?.href === section.href;
              const Icon = section.icon;
              const props = {
                "aria-current": active ? ("page" as const) : undefined,
                className: cn(
                  "flex min-h-9 w-full items-center gap-2.5 rounded-[var(--radius-inner)] px-2.5 py-1.5 text-left text-body font-medium transition-colors duration-150 ease-out max-lg:min-h-11",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink",
                  active
                    ? "bg-card-inset text-near-ink"
                    : "text-near-ink/80 hover:bg-card-inset/70 hover:text-near-ink",
                ),
                children: (
                  <>
                    <Icon className="size-4 shrink-0" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{t(sectionLabel(section))}</span>
                    {section.leaves ? <ArrowUpRightIcon aria-hidden="true" className="ml-auto size-3.5 shrink-0 text-soft-ink" /> : null}
                  </>
                ),
              };
              return onNavigate ? (
                <button key={section.href} type="button" onClick={() => onNavigate(section.href)} {...props} />
              ) : (
                <Link key={section.href} href={section.href} {...props} />
              );
            })}
          </div>
        );
      })}
    </nav>
  );
}

/**
 * "All Settings" (Deel frame 43): search over every setting, then the grouped
 * sections. From `lg` it is a card that scrolls on its own; below that a button
 * naming the current section opens the same thing in a side panel.
 */
export function SettingsNav({
  deniedHrefs,
  permissions,
  isOwner,
  isDemo,
}: {
  deniedHrefs: string[];
  permissions: Permission[];
  isOwner: boolean;
  isDemo: boolean;
}) {
  const t = useTranslations("shell.settingsNav");
  const searchText = useTranslations("shell.settingsSearch.ui");
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const panelInput = useRef<HTMLInputElement>(null);
  const entries = useMemo(
    () => visibleSettings(SETTINGS_ENTRIES, settingsViewer(permissions, { isOwner, isDemo })),
    [permissions, isOwner, isDemo],
  );
  const current = activeSection(pathname);

  // A link to a setting (a bookmark, the docs) lands on it like a search does.
  useEffect(() => {
    const { pathname: path, hash } = window.location;
    if (SETTINGS_ENTRIES.some((entry) => entry.href === `${path}${hash}`)) {
      revealSetting(path, hash.slice(1));
    }
  }, []);

  function go(href: Route) {
    setOpen(false);
    void goToSetting(router.push, href);
  }
  const select = (entry: SettingsEntry) => go(entry.href);

  return (
    <>
      <div className="hidden bg-pure-snow shadow-[var(--shadow-card)] lg:block lg:max-h-[inherit] lg:overflow-y-auto lg:rounded-[var(--radius-card)] lg:p-3">
        <p className="px-2 pb-3 pt-2 text-[17px] font-semibold tracking-tight text-near-ink">
          {t("allSettings")}
        </p>
        <SettingsSearch entries={entries} onSelect={select}>
          <SectionList deniedHrefs={deniedHrefs} />
        </SettingsSearch>
      </div>

      <div className="lg:hidden">
        <SidePanel
          open={open}
          onOpenChange={setOpen}
          title={t("allSettings")}
          // One height, so the field stays put while the results change.
          className="max-md:h-[calc(100dvh-0.75rem)]"
          initialFocusRef={panelInput}
          trigger={
            <button
              type="button"
              className="flex min-h-11 w-full items-center justify-between gap-3 rounded-[var(--radius-btn)] bg-pure-snow px-3.5 py-2 text-left text-body font-medium text-near-ink shadow-[var(--shadow-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink"
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {current ? searchText("current", { section: t(sectionLabel(current)) }) : t("settings")}
              </span>
              <ChevronsUpDownIcon aria-hidden="true" className="size-4 shrink-0 text-soft-ink" />
            </button>
          }
        >
          <SettingsSearch entries={entries} onSelect={select} inputRef={panelInput}>
            <SectionList deniedHrefs={deniedHrefs} onNavigate={go} />
          </SettingsSearch>
        </SidePanel>
      </div>
    </>
  );
}

/** The deepest section the address is in: the delivery log is not "Email". */
function activeSection(pathname: string) {
  return groups
    .flatMap((group) => group.sections)
    // General is the root of them all, so only its own address is in it.
    .filter((section) => pathname === section.href || (section.href !== "/settings" && pathname.startsWith(`${section.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0];
}

/**
 * Visible page title for the active settings section (Deel frame 41/43: the
 * section name sits above its cards, with its hint as a quiet subline).
 */
export function SettingsSectionHeading() {
  const t = useTranslations("shell.settingsNav");
  const pathname = usePathname();
  const section = activeSection(pathname);
  // Detail pages below a section (e.g. one integration) bring their own title.
  if (section && pathname !== section.href) return null;
  return (
    <PageHeader
      className="mb-5"
      title={section ? t(sectionLabel(section)) : t("settings")}
      description={section ? t(section.hint) : undefined}
    />
  );
}
