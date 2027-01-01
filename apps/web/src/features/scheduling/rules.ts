/**
 * Booking rules of an interview type or invitation (`rules` jsonb). Every
 * number and list is bounded, so stored rules cannot cause unbounded work.
 * Pure and client-safe.
 */

import { z } from "zod";

import type { MeetingProvider } from "@/features/interviews/delivery";
import type { InterviewMode, InterviewType } from "@/features/interviews/shared";

import { canStaff } from "./assign";

/** All divide a day, so the start-time grid is the same every day. */
export const SLOT_STEP_MINS = [5, 10, 15, 20, 30, 45, 60, 90, 120] as const;
export const MAX_PEOPLE = 20;
export const MAX_GROUPS = 5;
export const MAX_DURATION_MINS = 480;
export const MAX_BUFFER_MINS = 240;
export const MAX_HORIZON_DAYS = 60;
/** Longest span one listing request may ask for. */
export const MAX_REQUEST_DAYS = 31;

const DAY_MINS = 24 * 60;
const DAY_MS = DAY_MINS * 60_000;

const int = (min: number, max: number) => z.number().int().min(min).max(max);

const userIds = z
  .array(z.string().min(1).max(200))
  .max(MAX_PEOPLE)
  .refine((ids) => new Set(ids).size === ids.length, "Duplicate person.");

const groupSchema = z.strictObject({
  mode: z.enum(["all", "one"]),
  userIds: userIds.min(1),
  /** Invited, but their calendar never limits the times. */
  observerIds: userIds.default([]),
});

export type BookingGroup = z.infer<typeof groupSchema>;

const groupsSchema = z
  .array(groupSchema)
  .min(1)
  .max(MAX_GROUPS)
  .superRefine((groups, ctx) => {
    const interviewers = new Set(groups.flatMap((group) => group.userIds));
    const observers = new Set(groups.flatMap((group) => group.observerIds));
    if (new Set([...interviewers, ...observers]).size > MAX_PEOPLE) {
      ctx.addIssue({ code: "custom", message: `At most ${MAX_PEOPLE} people.` });
    }
    if ([...observers].some((id) => interviewers.has(id))) {
      ctx.addIssue({ code: "custom", message: "An observer cannot also be an interviewer." });
    }
    const everyone = new Set(
      groups.flatMap((group) => (group.mode === "all" ? group.userIds : [])),
    );
    const choices = groups.flatMap((group) => (group.mode === "one" ? [group.userIds] : []));
    if (!canStaff(choices, everyone)) {
      ctx.addIssue({ code: "custom", message: "Each group needs a person of its own." });
    }
  });

export const bookingRulesSchema = z.strictObject({
  v: z.literal(1),
  type: z.enum([
    "screening",
    "culture_fit",
    "technical",
    "onsite",
    "final",
  ] as const satisfies readonly InterviewType[]),
  mode: z.enum(["video", "phone", "onsite"] as const satisfies readonly InterviewMode[]),
  durationMins: int(5, MAX_DURATION_MINS),
  stepMins: z.literal(SLOT_STEP_MINS).default(30),
  bufferBeforeMins: int(0, MAX_BUFFER_MINS).default(0),
  bufferAfterMins: int(0, MAX_BUFFER_MINS).default(15),
  minNoticeMins: int(0, 30 * DAY_MINS).default(DAY_MINS),
  horizonDays: int(1, MAX_HORIZON_DAYS).default(14),
  expiryDays: int(1, MAX_HORIZON_DAYS).default(14),
  reminderDays: z.array(int(1, MAX_HORIZON_DAYS)).max(5).default([2, 5]),
  candidateCanReschedule: z.boolean().default(true),
  maxReschedules: int(0, 10).default(2),
  changeCutoffMins: int(0, 14 * DAY_MINS).default(12 * 60),
  candidateCanCancel: z.boolean().default(true),
  showInterviewerNames: z.boolean().default(true),
  provider: z
    .enum([
      "auto",
      "google_meet",
      "zoom",
      "teams",
      "jitsi",
      "external",
    ] as const satisfies readonly MeetingProvider[])
    .default("auto"),
  location: z.string().trim().max(500).nullable().default(null),
  /** What the candidate sees as the interview's name; NULL = the type. */
  publicName: z.string().trim().max(120).nullable().default(null),
  candidateMessage: z.string().trim().max(2000).nullable().default(null),
  groups: groupsSchema,
  calendarOutagePolicy: z.enum(["hold_back", "use_harly"]).default("hold_back"),
});

export type BookingRules = z.infer<typeof bookingRulesSchema>;
export type CalendarOutagePolicy = BookingRules["calendarOutagePolicy"];

/**
 * The start times the rules allow right now: `from` inclusive, `to` exclusive.
 * Without `requested` it is the whole policy window, which is what a booking
 * re-check must use. A listing request is clipped to it and to 31 days.
 */
export function bookingWindow(
  rules: Pick<BookingRules, "minNoticeMins" | "horizonDays">,
  now: Date,
  requested?: { from: Date; to: Date },
): { from: Date; to: Date } {
  const earliest = now.getTime() + rules.minNoticeMins * 60_000;
  const latest = now.getTime() + rules.horizonDays * DAY_MS;
  if (!requested) return { from: new Date(earliest), to: new Date(latest) };
  const from = Math.max(earliest, requested.from.getTime());
  const to = Math.min(latest, requested.to.getTime(), from + MAX_REQUEST_DAYS * DAY_MS);
  return { from: new Date(from), to: new Date(to) };
}
