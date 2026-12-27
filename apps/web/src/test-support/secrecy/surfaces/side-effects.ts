import { defineSurface, type Surface } from "../surface";

/** What reaches the candidate without them asking: email, calendar, automations. */
export const sideEffectSurfaces: Surface[] = [
  defineSurface({
    name: "candidate emails and calendar files",
    covers: {
      // Every kind the cron jobs and the outbox can send this candidate.
      emails: [
        "pipeline.stage",
        "pipeline.rejected",
        "interview.scheduled",
        "interview.rescheduled",
        "interview.canceled",
        "interview.reminder",
        "application.received.candidate",
      ],
    },
    // The rejection email itself.
    reveals: "after",
    observe: async (world) => world.deliver(),
  }),
  defineSurface({
    name: "automations started by the rejection",
    covers: {
      automations: [
        "move_stage",
        "set_status",
        "request_documents",
        "send_document_for_signature",
        "schedule_interview",
        "reschedule_interview",
        "cancel_interview",
        "send_offer",
        "erase_candidate_data",
        "http_request",
        "send_email",
        "send_booking_link",
      ],
    },
    reveals: "after",
    observe: async (world) => {
      const { and, asc, eq } = await import("drizzle-orm");
      const { db, domainEventOutbox } = await import("@harly/db");
      const { rejectionHold } = await import("@/features/automations/rejection-hold");
      const { ACTION_CANDIDATE_VISIBILITY } = await import("@/features/automations/rejection-hold-policy");
      const events = await db
        .select()
        .from(domainEventOutbox)
        .where(and(eq(domainEventOutbox.workspaceId, world.workspaceId), eq(domainEventOutbox.aggregateId, world.ids.application)))
        .orderBy(asc(domainEventOutbox.eventName));
      const visible = Object.entries(ACTION_CANDIDATE_VISIBILITY)
        .filter(([, visibility]) => visibility !== "internal")
        .map(([type]) => type as keyof typeof ACTION_CANDIDATE_VISIBILITY);
      // Only what would run now can be noticed; a waiting or dropped step is silent.
      // Events of other changes (a move, a withdrawal) run for both candidates.
      const fromRejection = events.filter((event) => {
        const payload = event.payload as { toStatus?: string; status?: string };
        return event.eventName === "application.rejected" || payload.toStatus === "rejected" || payload.status === "rejected";
      });
      const runs: string[] = [];
      for (const event of fromRejection) {
        for (const actionType of visible) {
          const hold = await rejectionHold({
            workspaceId: world.workspaceId,
            run: { parentRunId: null, triggerEvent: event.eventName, triggerPayload: event.payload },
            actionType,
            input: {},
            targetFields: [],
          });
          if (!hold) runs.push(`${event.eventName} -> ${actionType}`);
        }
      }
      return runs;
    },
  }),
];
