"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { Route } from "next";
import {
  Briefcase,
  CalendarPlus,
  FileUp,
  ListTodo,
  Plus,
  UserPlus,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { withHint, ariaKeys } from "@/components/dashboard/shortcuts/catalog";
import { cn } from "@/lib/utils";

type CreateAction = {
  label: string;
  hint: string;
  icon: LucideIcon;
  href: Route;
  permission: string;
};

// Each link lands on the form itself (`?new=1` opens the drawer/sheet), not
// on a list the recruiter then has to hunt through.
const HIRING: CreateAction[] = [
  {
    label: "job",
    hint: "jobHint",
    icon: Briefcase,
    href: "/dashboard/jobs/new" as Route,
    permission: "jobs:create",
  },
  {
    label: "candidate",
    hint: "candidateHint",
    icon: UserPlus,
    href: "/dashboard/candidates?new=1" as Route,
    permission: "candidates:edit",
  },
  {
    label: "importCandidates",
    hint: "importHint",
    icon: FileUp,
    href: "/dashboard/candidates?import=csv" as Route,
    permission: "candidates:edit",
  },
];

const WORK: CreateAction[] = [
  {
    label: "task",
    hint: "taskHint",
    icon: ListTodo,
    href: "/dashboard/tasks?new=1" as Route,
    permission: "tasks:write",
  },
  {
    label: "interview",
    hint: "interviewHint",
    icon: CalendarPlus,
    href: "/dashboard/calendars" as Route,
    permission: "interviews:manage",
  },
];

/** Row recipe: plain 16 px icon, label + one-line hint, 40 px tall. */
const itemClass = "min-h-10 items-start gap-2.5 rounded-[var(--radius-md)] px-2 py-1";

function ItemContent({ icon: Icon, label, hint }: { icon: CreateAction["icon"]; label: string; hint: string }) {
  return (
    <>
      <Icon className="mt-0.5 size-4 shrink-0 text-soft-ink" strokeWidth={1.8} />
      <span className="min-w-0">
        <span className="block text-small font-medium text-near-ink">{label}</span>
        <span className="block truncate text-caption text-soft-ink">{hint}</span>
      </span>
    </>
  );
}

function ActionItem({ action }: { action: CreateAction }) {
  const t = useTranslations("shell.quickCreate");
  return (
    <DropdownMenuItem asChild className={itemClass}>
      <Link href={action.href}>
        <ItemContent icon={action.icon} label={t(action.label)} hint={t(action.hint)} />
      </Link>
    </DropdownMenuItem>
  );
}

/** True when the "+" menu would show at least one entry for this viewer. */
export function canQuickCreate(userPermissions: string[], hasInvite: boolean) {
  return (
    hasInvite ||
    [...HIRING, ...WORK].some((action) => userPermissions.includes(action.permission))
  );
}

/**
 * Header "+" — one round ink control (the only solid action in the band) that
 * opens straight into creation flows, filtered by what the viewer may do.
 */
export function QuickCreateButton({
  userPermissions,
  onInvite,
  open,
  onOpenChange,
}: {
  userPermissions: string[];
  onInvite?: () => void;
  /** Optional control, so the "c" shortcut can open the menu. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const t = useTranslations("shell.quickCreate");
  const can = (action: CreateAction) => userPermissions.includes(action.permission);
  const hiring = HIRING.filter(can);
  const work = WORK.filter(can);
  if (hiring.length === 0 && work.length === 0 && !onInvite) return null;

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger
            aria-label={t("create")}
            aria-keyshortcuts={ariaKeys("create.open")}
            className={cn(
              "inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-near-ink text-pure-snow",
              "transition-[background-color,transform] duration-150 ease-out hover:bg-near-ink-hover active:scale-95",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-near-ink focus-visible:ring-offset-2 focus-visible:ring-offset-warm-paper",
              "data-[state=open]:[&>svg]:rotate-45",
            )}
          >
            <Plus className="size-[18px] transition-transform duration-200 ease-out" strokeWidth={2.25} />
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{withHint(t("create"), "create.open")}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" sideOffset={8} className="w-72 p-1.5">
        {hiring.length > 0 ? (
          <>
            <DropdownMenuLabel className="type-col-head px-2 pb-1 pt-1.5">{t("hiring")}</DropdownMenuLabel>
            {hiring.map((action) => (
              <ActionItem key={t(action.label)} action={action} />
            ))}
          </>
        ) : null}
        {work.length > 0 ? (
          <>
            {hiring.length > 0 ? <DropdownMenuSeparator className="my-1.5" /> : null}
            <DropdownMenuLabel className="type-col-head px-2 pb-1 pt-1.5">{t("work")}</DropdownMenuLabel>
            {work.map((action) => (
              <ActionItem key={t(action.label)} action={action} />
            ))}
          </>
        ) : null}
        {onInvite ? (
          <>
            <DropdownMenuSeparator className="my-1.5" />
            <DropdownMenuItem onSelect={onInvite} className={itemClass}>
              <ItemContent icon={UsersRound} label={t("invite")} hint={t("inviteHint")} />
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
