import "server-only";

import { eq } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import { getWorkspaceGCalConfig } from "@/lib/gcal/config";

/**
 * Which calendar new interview events are written to. One writer: Outlook only
 * when someone turned it on, otherwise Google when connected, as before.
 * Connecting Microsoft for Teams or mail never starts writing events.
 */

export type CalendarProvider = "google_calendar" | "outlook_calendar";

type Database = Pick<typeof db, "select">;

/** Kept among the Outlook notification events, which ignore what they do not know. */
export const OUTLOOK_WRITER_MARK = "calendar:write";

export const hasWriterMark = (events: unknown): boolean =>
  Array.isArray(events) && events.includes(OUTLOOK_WRITER_MARK);

/** What is connected, from the database alone. */
export async function connectedAccounts(
  database: Database,
  workspaceId: string,
): Promise<{ google: boolean; outlook: { accountEmail: string | null } | null }> {
  const [row] = await database
    .select({
      gcal: workspaceSettings.gcalEnabled,
      gcalToken: workspaceSettings.gcalRefreshTokenCiphertext,
      outlook: workspaceSettings.outlookEnabled,
      outlookToken: workspaceSettings.outlookRefreshTokenCiphertext,
      outlookEmail: workspaceSettings.outlookAccountEmail,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId));
  return {
    google: Boolean(row?.gcal && row.gcalToken && process.env.GOOGLE_CLIENT_ID),
    outlook: row?.outlook && row.outlookToken ? { accountEmail: row.outlookEmail } : null,
  };
}

export async function outlookIsWriter(workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ events: workspaceSettings.outlookEvents })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId));
  return hasWriterMark(row?.events);
}

export async function calendarWriter(
  workspaceId: string,
): Promise<{ write: CalendarProvider | null; google: boolean }> {
  const [outlook, google] = await Promise.all([
    outlookIsWriter(workspaceId),
    getWorkspaceGCalConfig(workspaceId),
  ]);
  return {
    // A revoked Outlook login keeps the choice: the failure shows, and nothing
    // moves to another calendar on its own.
    write: outlook ? "outlook_calendar" : google ? "google_calendar" : null,
    google: Boolean(google),
  };
}
