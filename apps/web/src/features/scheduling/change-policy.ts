/** What a candidate may still do with a booked interview. Pure and client-safe. */

import { canStaff } from "./assign";
import type { BookingGroup, BookingRules } from "./rules";

export type ChangeRefusal = "not_allowed" | "too_late" | "limit";

export type ChangePolicy = {
  reschedule: "ok" | ChangeRefusal;
  cancel: "ok" | Exclude<ChangeRefusal, "limit">;
  /** Changes are possible until this instant. */
  changeBy: Date;
  movesLeft: number;
};

export function changePolicy(
  rules: Pick<BookingRules, "candidateCanReschedule" | "candidateCanCancel" | "maxReschedules" | "changeCutoffMins">,
  rescheduleCount: number,
  startsAt: Date,
  now: Date,
): ChangePolicy {
  const changeBy = new Date(startsAt.getTime() - rules.changeCutoffMins * 60_000);
  const tooLate = now >= changeBy;
  const movesLeft = Math.max(0, rules.maxReschedules - rescheduleCount);
  return {
    reschedule: !rules.candidateCanReschedule ? "not_allowed" : tooLate ? "too_late" : movesLeft === 0 ? "limit" : "ok",
    cancel: !rules.candidateCanCancel ? "not_allowed" : tooLate ? "too_late" : "ok",
    changeBy,
    movesLeft,
  };
}

/**
 * The rules a booked interview is moved within. It keeps its own length and
 * buffers. While the people on it still satisfy the groups, the groups apply
 * (a "one of" may pick somebody else); when the team put other people on it by
 * hand, those people are the panel.
 */
export function movedRules(
  rules: BookingRules,
  interview: { durationMins: number; bufferBeforeMins: number | null; bufferAfterMins: number | null },
  current: { interviewerIds: readonly string[]; observerIds: readonly string[] },
): BookingRules {
  const attending = new Set(current.interviewerIds);
  const panel = new Set(rules.groups.flatMap((group) => group.userIds));
  const everyone = new Set(rules.groups.flatMap((group) => (group.mode === "all" ? group.userIds : [])));
  const choices = rules.groups.flatMap((group) => (group.mode === "one" ? [group.userIds] : []));
  const asRules =
    attending.size === everyone.size + choices.length &&
    [...attending].every((id) => panel.has(id)) &&
    [...everyone].every((id) => attending.has(id)) &&
    canStaff(choices.map((ids) => ids.filter((id) => attending.has(id))), everyone);
  const groups: BookingGroup[] =
    asRules || attending.size === 0
      ? rules.groups
      : [{ mode: "all", userIds: [...attending], observerIds: current.observerIds.filter((id) => !attending.has(id)) }];
  return {
    ...rules,
    groups,
    durationMins: interview.durationMins,
    bufferBeforeMins: interview.bufferBeforeMins ?? rules.bufferBeforeMins,
    bufferAfterMins: interview.bufferAfterMins ?? rules.bufferAfterMins,
  };
}
