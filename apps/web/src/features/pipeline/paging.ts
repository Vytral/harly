/** Client-safe contracts of the paged pipeline. */

/** Cards read per stage (board) or per tab (list) at a time. */
export const PIPELINE_PAGE_SIZE = 50;
/** The list's tab holding every stage. */
export const ALL_STAGES = "__all__";

/**
 * Where a dragged card goes in its column, relative to a card the recruiter
 * can see. Null is the end of the whole column.
 */
export type Placement = { before: string } | { after: string } | null;
