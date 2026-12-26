/**
 * How many applications one bulk action takes, shared by the board, the list
 * and the server checks. A bulk action is atomic, so it is never split.
 */

/** Move, hire, reject, withdraw or reactivate. */
export const MAX_BULK_APPLICATIONS = 100;

/** Set or clear the owner. */
export const MAX_OWNER_BULK = 200;
