import "server-only";

import { eq, sql } from "drizzle-orm";

import { db, workspaceSettings } from "@harly/db";

import { getWorkspaceGCalConfig } from "@/lib/gcal/config";

/**
 * Which calendar new interview events are written to. One writer: Outlook only
 * when someone turned it on, otherwise Google when connected, as before.
 * Connecting Microsoft for Teams or mail never starts writing events.
 */

export type CalendarProvider = "google_calendar" | "outlook_calendar";

type Database = Pick<typeof db, "select">;

/** What is connected, and whether members' calendars may be read, from the database alone. */
export async function connectedAccounts(
  database: Database,
  workspaceId: string,
): Promise<{
  google: boolean;
  outlook: { accountEmail: string | null } | null;
  /** Somebody turned it on: without that no provider is asked about anybody. */
  readMembers: boolean;
}> {
  const [row] = await database
    .select({
      gcal: workspaceSettings.gcalEnabled,
      gcalToken: workspaceSettings.gcalRefreshTokenCiphertext,
      outlook: workspaceSettings.outlookEnabled,
      outlookToken: workspaceSettings.outlookRefreshTokenCiphertext,
      outlookEmail: workspaceSettings.outlookAccountEmail,
      readMembers: workspaceSettings.readMemberCalendars,
    })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId));
  return {
    google: Boolean(row?.gcal && row.gcalToken && process.env.GOOGLE_CLIENT_ID),
    outlook: row?.outlook && row.outlookToken ? { accountEmail: row.outlookEmail } : null,
    readMembers: row?.readMembers === true,
  };
}

export async function outlookIsWriter(workspaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ writer: workspaceSettings.calendarWriter })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId));
  return row?.writer === "outlook_calendar";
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

/**
 * A workspace's first calendar connection starts reading members' calendars,
 * unless somebody has chosen. A new sign-in, or a second provider beside one
 * that was already there, changes nothing. For the update half of the upsert
 * that stores the connection, where the columns still hold what was there.
 */
export const readMemberCalendarsOnConnect = () => sql`case
  when ${workspaceSettings.gcalEnabled} or ${workspaceSettings.gcalAccountEmail} is not null
    or ${workspaceSettings.outlookEnabled} or ${workspaceSettings.outlookAccountEmail} is not null
    or ${workspaceSettings.outlookCalendarId} is not null
  then ${workspaceSettings.readMemberCalendars}
  else coalesce(${workspaceSettings.readMemberCalendars}, true)
end`;

/** The workspace's choice; null while nobody has made one. */
export async function memberCalendarsChoice(workspaceId: string): Promise<boolean | null> {
  const [row] = await db
    .select({ reads: workspaceSettings.readMemberCalendars })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.organizationId, workspaceId));
  return row?.reads ?? null;
}
