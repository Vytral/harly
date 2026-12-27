import { defineSurface, type Surface } from "../surface";

export const isInvitationMail = (mail: unknown) =>
  (mail as { body?: { component?: string } }).body?.component === "InterviewInvitation";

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
    // The booking invitation has a surface of its own: it tells sooner than the sweeps.
    observe: async (world) => (await world.deliver()).filter((mail) => !isInvitationMail(mail)),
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
        "send_scheduling_link",
      ],
    },
    reveals: "after",
    observe: async (world) => {
      const { and, asc, eq } = await import("drizzle-orm");
      const { db, domainEventOutbox } = await import("@harly/db");
      const { rejectionHold } = await import("@/features/automations/rejection-hold");
      const { registeredActionTypes, getAutomationTool } = await import("@/features/automations/registry");
      const events = await db
        .select()
        .from(domainEventOutbox)
        .where(and(eq(domainEventOutbox.workspaceId, world.workspaceId), eq(domainEventOutbox.aggregateId, world.ids.application)))
        .orderBy(asc(domainEventOutbox.eventName));
      const visible = registeredActionTypes().filter(
        (type) => getAutomationTool(type, 1)?.candidateVisible !== false,
      );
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
  // Not candidate-visible, so never held: running them must not reach the candidate either.
  defineSurface({
    name: "team steps of an automation",
    covers: {},
    reveals: "never",
    acts: true,
    observe: async (world) => {
      const { count, eq, sql } = await import("drizzle-orm");
      const { candidatePortalNotifications, db, emailOutbox, workflowDefinitions } = await import("@harly/db");
      const { getAutomationTool } = await import("@/features/automations/registry");
      const reaching = async () => {
        const [mail] = await db
          .select({ total: count() })
          .from(emailOutbox)
          .where(sql`${emailOutbox.workspaceId} = ${world.workspaceId} and position(${world.email} in ${emailOutbox.payload}::text) > 0`);
        const [portal] = await db
          .select({ total: count() })
          .from(candidatePortalNotifications)
          .where(eq(candidatePortalNotifications.workspaceId, world.workspaceId));
        return { mail: mail!.total, portal: portal!.total };
      };
      const { applications } = await import("@harly/db");
      // An owner change moves the application's "last update", which a held
      // rejection pins whatever the team does. Put it back for the surfaces after.
      const [{ updatedAt }] = (await db
        .select({ updatedAt: applications.updatedAt })
        .from(applications)
        .where(eq(applications.id, world.ids.application))) as [{ updatedAt: Date }];
      const before = await reaching();
      const [workflow] = await db
        .insert(workflowDefinitions)
        .values({
          workspaceId: world.workspaceId,
          name: "Team steps",
          triggerEvent: "application.rejected",
          createdById: world.userId,
          trigger: { event: "application.rejected" },
          conditions: [],
          actions: [],
          enabled: false,
        })
        .returning({ id: workflowDefinitions.id });
      const payload = {
        application: { id: world.ids.application, candidateId: world.ids.candidate, jobId: world.ids.job },
      };
      const steps = [
        ["assign_owner", { pool: "members", members: [world.userId] }],
        ["request_feedback", { reviewers: "members", members: [world.userId] }],
        ["notify_team", { members: [world.userId], title: "Look at this application" }],
      ] as const;
      for (const [type, input] of steps) {
        const tool = getAutomationTool(type, 1)!;
        const result = await tool.run(tool.schema.parse(input), {
          workspaceId: world.workspaceId,
          actorUserId: world.userId,
          triggerEvent: "application.rejected",
          triggerPayload: payload,
          effectKey: `secrecy:${workflow!.id}:${type}`,
          nodeId: type,
          runId: workflow!.id,
          workflowId: workflow!.id,
        });
        if (!result.success) throw new Error(`${type}: ${result.error}`);
      }
      const after = await reaching();
      await db.update(applications).set({ updatedAt }).where(eq(applications.id, world.ids.application));
      return { mail: after.mail - before.mail, portal: after.portal - before.portal };
    },
  }),
];
