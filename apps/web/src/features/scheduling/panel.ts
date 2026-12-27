import type { BookingRules } from "./rules";

/** Who a hand-made interview starts with: everyone who must attend, and the first of each "one of". */
export function panelOfRules(rules: Pick<BookingRules, "groups">): string[] {
  return [
    ...new Set(rules.groups.flatMap((group) => (group.mode === "all" ? group.userIds : group.userIds.slice(0, 1)))),
  ];
}
