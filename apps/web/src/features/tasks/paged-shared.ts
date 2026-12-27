import type { TaskItem } from "./shared";

/** Client-safe shapes of the paged task list. */

export const TASK_PAGE_SIZE = 30;

export type TaskLayout = "list" | "board";

/** The sections of the list and the columns of the board, in order. */
export const TASK_GROUPS: Record<TaskLayout, readonly string[]> = {
  list: ["overdue", "today", "week", "later", "none", "completed", "canceled"],
  board: ["pending", "in_progress", "completed", "canceled"],
};

export type TaskGroup = {
  key: string;
  total: number;
  items: TaskItem[];
  nextCursor: string | null;
};

export type TaskSummary = { open: number; overdue: number; done: number };
