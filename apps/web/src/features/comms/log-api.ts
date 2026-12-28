import "server-only";

import { z } from "zod";

import { COMMUNICATION_REASONS, type Communication } from "./log-shared";

/** The log as REST and MCP publish it. */
export const communicationSchema = z.object({
  id: z.string().uuid(),
  kind: z
    .string()
    .describe("An email kind such as `pipeline.stage` or `offer.extended`, `message`, `stage.email` (a decision not to send) or `portal.notice`."),
  channel: z.enum(["email", "portal"]),
  state: z.enum(["queued", "scheduled", "held", "sent", "bounced", "complained", "failed", "cancelled", "not_sent"]),
  reason: z.enum(COMMUNICATION_REASONS).nullable().describe("Why it was not sent, cancelled or failed, when Harly knows."),
  createdAt: z.string(),
  scheduledFor: z.string().nullable(),
  sentAt: z.string().nullable(),
  sender: z
    .object({
      type: z.enum(["user", "automation", "api", "mcp", "assistant", "mailbox", "system"]),
      name: z.string().nullable(),
    })
    .nullable(),
  language: z.string().nullable(),
  applicationId: z.string().uuid().nullable(),
  jobTitle: z.string().nullable(),
  subject: z.string().nullable().describe("Null when there is none or when the key creator may not open it."),
  stageName: z.string().nullable(),
  title: z.string().nullable().describe("Portal notices only: what the notice says."),
  link: z.object({ type: z.enum(["thread", "application", "interview", "offer"]), id: z.string().uuid() }).nullable(),
});

export function serializeCommunication(item: Communication): z.infer<typeof communicationSchema> {
  const { at, locale, notice, ...rest } = item;
  return {
    ...rest,
    createdAt: at,
    language: locale,
    title: notice?.params ? notice.title : null,
  };
}

/** A cursor this log issued; anything else would reach the database as a bad cast. */
export const communicationCursorSchema = z.object({ createdAt: z.iso.datetime(), id: z.uuid() });
