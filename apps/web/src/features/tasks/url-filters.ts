import { TASK_PRIORITIES, TASK_STATUSES, type TaskPriority, type TaskStatus } from "./shared";

/**
 * Task filters that live in the URL, so a link (Home's "Tasks due") lands on
 * exactly the rows it counted and a filtered view survives a reload. Values of
 * one key are OR'ed, keys are AND'ed. A key may repeat (`?status=a&status=b`)
 * or hold a comma list (`?due=overdue,today`), as older links do.
 *
 *   ?owner=me|<userId>   assignee ("me" is the viewer)
 *   ?priority=urgent
 *   ?status=pending,in_progress
 *   ?due=overdue,today   overdue | today | due | no_due
 *   ?kind=follow_up      task | follow_up
 *   ?q=text              title, candidate, job or assignee
 *
 * No params means no filter. Unknown values are ignored.
 */

export const TASK_DUE_VALUES = ["overdue", "today", "due", "no_due"] as const;
export type TaskDueValue = (typeof TASK_DUE_VALUES)[number];

export const TASK_KINDS = ["task", "follow_up"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const TASK_FILTER_KEYS = ["q", "owner", "priority", "status", "due", "kind"] as const;
export type TaskFilterKey = (typeof TASK_FILTER_KEYS)[number];
/** What a saved view keeps: the filters and the layout (`view=board`). */
export const TASK_VIEW_KEYS = [...TASK_FILTER_KEYS, "view"] as const;

export type TaskFilter = {
  q: string;
  owner: string[];
  priority: TaskPriority[];
  status: TaskStatus[];
  due: TaskDueValue[];
  kind: TaskKind[];
};

const MAX_VALUES = 50;

export type TaskParams =
  | URLSearchParams
  | Partial<Record<string, string | readonly string[] | undefined>>;

function values(params: TaskParams, key: string): string[] {
  const raw = params instanceof URLSearchParams ? params.getAll(key) : [params[key] ?? []].flat();
  return [...new Set(raw.flatMap((item) => item.split(",")).map((item) => item.trim()))]
    .filter((item) => item !== "" && item !== "all")
    .slice(0, MAX_VALUES);
}

/** Known values only, in canonical order. */
const known = <T extends string>(raw: string[], allowed: readonly T[]): T[] =>
  allowed.filter((value) => raw.includes(value));

export function parseTaskFilters(params: TaskParams): TaskFilter {
  const first = (key: string) =>
    params instanceof URLSearchParams ? (params.get(key) ?? "") : ([params[key] ?? ""].flat()[0] ?? "");
  const owner = values(params, "owner");
  return {
    q: first("q").trim().slice(0, 100),
    owner: owner.length > 0 ? owner : values(params, "assignee"),
    priority: known(values(params, "priority"), TASK_PRIORITIES),
    status: known(values(params, "status"), TASK_STATUSES),
    due: known(values(params, "due"), TASK_DUE_VALUES),
    kind: known(values(params, "kind"), TASK_KINDS),
  };
}

/** The canonical query string of the filters; empty without any. */
export function serializeTaskFilters(filter: TaskFilter): string {
  const params = new URLSearchParams();
  for (const key of TASK_FILTER_KEYS) {
    for (const value of [filter[key]].flat()) {
      if (value) params.append(key, value);
    }
  }
  return params.toString();
}
