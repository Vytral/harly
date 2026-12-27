/** Who takes part, from the people who are free. Pure and client-safe. */

import type { BookingGroup } from "./rules";

/**
 * True when every list can get its own person, none of them in `taken`.
 * One person is used once per interview.
 */
export function canStaff(
  lists: readonly (readonly string[])[],
  taken: ReadonlySet<string>,
): boolean {
  const holder = new Map<string, number>();
  const place = (index: number, seen: Set<string>): boolean => {
    for (const userId of lists[index]) {
      if (taken.has(userId) || seen.has(userId)) continue;
      seen.add(userId);
      const other = holder.get(userId);
      if (other === undefined || place(other, seen)) {
        holder.set(userId, index);
        return true;
      }
    }
    return false;
  };
  return lists.every((_, index) => place(index, new Set()));
}

export type AssigneeLoad = {
  /** Interviews booked for this person in the next 14 days. */
  upcomingCount: number;
  /** Last time self-booking picked this person, null when never. */
  lastAssignedAt: Date | null;
};

export type Assignment = {
  /** The lead: the first person of the first group. */
  interviewerId: string;
  panelIds: string[];
  observerIds: string[];
};

/**
 * Pick the people for one slot. `eligible` is the slot's list per group. In a
 * "one of" group: fewest upcoming interviews, then longest since self-booking
 * picked them, then user id, as long as the groups after it can still be
 * staffed. Null when the groups cannot be staffed.
 */
export function chooseAssignment(
  groups: readonly BookingGroup[],
  eligible: readonly (readonly string[])[],
  loads: ReadonlyMap<string, AssigneeLoad>,
): Assignment | null {
  const taken = new Set<string>();
  groups.forEach((group, index) => {
    if (group.mode === "all") eligible[index].forEach((id) => taken.add(id));
  });

  const rank = (userId: string) => {
    const load = loads.get(userId);
    return [load?.upcomingCount ?? 0, load?.lastAssignedAt?.getTime() ?? -Infinity] as const;
  };
  const byPreference = (a: string, b: string) => {
    const [countA, lastA] = rank(a);
    const [countB, lastB] = rank(b);
    if (countA !== countB) return countA - countB;
    if (lastA !== lastB) return lastA < lastB ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  };

  const chosen: string[] = [];
  const pending = groups.flatMap((group, index) =>
    group.mode === "one" ? [eligible[index]] : [],
  );
  let next = 0;
  for (const [index, group] of groups.entries()) {
    if (group.mode === "all") {
      chosen.push(...eligible[index]);
      continue;
    }
    const own = pending[next++];
    const pick = [...own]
      .sort(byPreference)
      .find((id) => !taken.has(id) && canStaff(pending.slice(next), new Set([...taken, id])));
    if (pick === undefined) return null;
    taken.add(pick);
    chosen.push(pick);
  }

  const [interviewerId, ...panelIds] = [...new Set(chosen)];
  if (interviewerId === undefined) return null;
  const observerIds = [...new Set(groups.flatMap((group) => group.observerIds))].filter(
    (id) => !taken.has(id),
  );
  return { interviewerId, panelIds, observerIds };
}
