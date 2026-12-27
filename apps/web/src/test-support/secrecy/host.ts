/** What the test file's mocks write to and the worlds read. */

export type SentMail = { workspaceId: string; options: Record<string, unknown> };

export const host = {
  /** Portal session cookie of the world being observed. */
  sessionToken: "",
  mailbox: [] as SentMail[],
  /** Work handed to `after()`. */
  pending: [] as Array<Promise<unknown>>,
};
