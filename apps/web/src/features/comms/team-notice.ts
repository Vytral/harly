/**
 * Who on the team is told when an application reaches a stage, beyond whoever
 * hears of every move. Pure and client safe. Members only: there is no way to
 * name an outside address, and `decide()` still drops anyone who may not open
 * the candidate.
 */
import { z } from "zod";

import type { StageTeamNotice } from "@harly/db";

export const TEAM_NOTICE_ROLES = ["recruiter", "hiring_manager", "interviewer"] as const;
export type TeamNoticeRole = (typeof TEAM_NOTICE_ROLES)[number];
export const TEAM_NOTICE_MAX_MEMBERS = 100;

export const teamNoticeSchema = z
  .object({
    /** The application's owner. */
    owner: z.boolean().optional(),
    /** Everyone on the job's hiring team. */
    team: z.boolean().optional(),
    /** Hiring team members with one of these roles. */
    roles: z.array(z.enum(TEAM_NOTICE_ROLES)).max(TEAM_NOTICE_ROLES.length).optional(),
    userIds: z.array(z.string().min(1).max(200)).max(TEAM_NOTICE_MAX_MEMBERS).optional(),
  })
  .strict();

/** The stored form: only what is chosen, or null when nobody is. */
export function normaliseTeamNotice(
  notice: StageTeamNotice | null | undefined,
): StageTeamNotice | null {
  if (!notice) return null;
  const roles = TEAM_NOTICE_ROLES.filter((role) => notice.roles?.includes(role));
  const userIds = [...new Set(notice.userIds ?? [])].sort();
  const result: StageTeamNotice = {
    ...(notice.owner ? { owner: true } : {}),
    ...(notice.team ? { team: true } : {}),
    ...(roles.length ? { roles } : {}),
    ...(userIds.length ? { userIds } : {}),
  };
  return Object.keys(result).length ? result : null;
}

export const sameTeamNotice = (a: StageTeamNotice | null, b: StageTeamNotice | null) =>
  JSON.stringify(normaliseTeamNotice(a)) === JSON.stringify(normaliseTeamNotice(b));

/** Whether a member is one of those the rule names, however many ways. */
export function isNamedByTeamNotice(
  notice: StageTeamNotice,
  member: { userId: string; ownsApplication: boolean; teamRole: string | undefined },
): boolean {
  return Boolean(
    (notice.owner && member.ownsApplication) ||
      (notice.team && member.teamRole) ||
      (member.teamRole && notice.roles?.includes(member.teamRole as TeamNoticeRole)) ||
      notice.userIds?.includes(member.userId),
  );
}

/** Flat and without ids, for the audit entry. */
export const teamNoticeAudit = (notice: StageTeamNotice | null) => ({
  owner: Boolean(notice?.owner),
  team: Boolean(notice?.team),
  roles: notice?.roles?.join(",") ?? "",
  members: notice?.userIds?.length ?? 0,
});
