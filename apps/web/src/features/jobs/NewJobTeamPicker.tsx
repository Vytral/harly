"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Plus, X } from "lucide-react";

import { FormSection } from "@/components/ui/Form";
import { UserAvatar } from "@/components/ui/UserAvatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import type { HiringTeamRole, WorkspaceMemberOption } from "./hiring-team-data";

const ROLES: HiringTeamRole[] = ["recruiter", "hiring_manager", "interviewer"];

/**
 * Hiring team for a job that does not exist yet. The creator is always the
 * first recruiter; whoever is added here joins when the job is created, and is
 * told. Submitted as `hiringTeamJson`.
 */
export function NewJobTeamPicker({
  members,
  currentUserId,
}: {
  members: WorkspaceMemberOption[];
  currentUserId: string;
}) {
  const t = useTranslations("jobs.hiringTeam");
  const [team, setTeam] = useState<Array<{ userId: string; role: HiringTeamRole }>>([]);
  const roleLabels: Record<HiringTeamRole, string> = {
    recruiter: t("recruiter"),
    hiring_manager: t("hiringManager"),
    interviewer: t("interviewer"),
  };
  const chosen = new Set(team.map((entry) => entry.userId));
  const available = members.filter(
    (member) => member.userId !== currentUserId && !chosen.has(member.userId),
  );
  const byId = new Map(members.map((member) => [member.userId, member]));

  return (
    <FormSection
      title={t("title")}
      description={t("newJobDescription")}
      contentClassName="divide-y divide-border/60"
      action={
        available.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="sm">
                <Plus className="size-4" />
                {t("addMember")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-56">
              {available.map((member) => (
                <DropdownMenuItem
                  key={member.userId}
                  className="gap-2.5"
                  onClick={() =>
                    setTeam((current) => [...current, { userId: member.userId, role: "interviewer" }])
                  }
                >
                  <UserAvatar name={member.name} src={member.image} size="sm" />
                  <span className="min-w-0">
                    <span className="block truncate text-sm">{member.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {member.email}
                    </span>
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null
      }
    >
      <input type="hidden" name="hiringTeamJson" value={JSON.stringify(team)} />
      <p className="px-2 py-2 text-sm text-soft-ink">{t("creatorIsRecruiter")}</p>
      {team.map((entry) => {
        const member = byId.get(entry.userId);
        if (!member) return null;
        return (
          <div key={entry.userId} className="flex items-center gap-3 px-2 py-2">
            <UserAvatar name={member.name} src={member.image} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{member.name}</p>
              <p className="truncate text-xs text-muted-foreground">{member.email}</p>
            </div>
            <Select
              value={entry.role}
              onValueChange={(role) =>
                setTeam((current) =>
                  current.map((row) =>
                    row.userId === entry.userId ? { ...row, role: role as HiringTeamRole } : row,
                  ),
                )
              }
            >
              <SelectTrigger aria-label={t("roleFor", { name: member.name })} size="sm" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((role) => (
                  <SelectItem key={role} value={role}>
                    {roleLabels[role]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground hover:text-destructive"
              aria-label={t("removeMember", { name: member.name })}
              onClick={() =>
                setTeam((current) => current.filter((row) => row.userId !== entry.userId))
              }
            >
              <X className="size-4" />
            </Button>
          </div>
        );
      })}
    </FormSection>
  );
}
