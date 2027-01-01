import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { interpolateTemplate } from "@/features/email-templates/interpolate";

import { defineAction } from "../define";
import { id } from "../support/schemas";

const addNoteSchema = z.object({
  body: z.string().trim().min(1).max(2000),
  /** Override which candidate the note targets; defaults to the trigger's. */
  candidateId: z.string().min(1).optional(),
});

export default defineAction<z.infer<typeof addNoteSchema>>({
  id: "add_note",
  version: 1,
  label: "Add candidate note",
  schema: addNoteSchema,
  output: z.object({ noteId: id.optional(), candidateId: id }).passthrough(),
  permission: "collab:write",
  category: "candidate",
  effect: "internal_write",
  candidateVisible: false,
  targetFields: ["candidateId"],
  outputFields: ["noteId", "candidateId"],
  integrationRequirements: [],
  simulation: {
    mode: "stateful",
    scenarios: ["success"],
    fixture: { noteId: "sim-note-1", candidateId: "sim-candidate-1" },
  },
  manifest: {
    label: "Add candidate note",
    description: "Append a timeline note to the candidate record.",
    targetPolicy: "trigger_or_override",
    inputs: [
      {
        name: "candidateId",
        type: "string",
        required: false,
        description: "Candidate ID. Inferred from trigger event if omitted.",
        format: "uuid",
        supportsBinding: true,
      },
      {
        name: "content",
        type: "string",
        required: true,
        description: "Note body text. Supports {{variable}} interpolation.",
        format: "template_string",
        maxLength: 5000,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "noteId", type: "string", nullable: false, description: "Created note ID" },
      { path: "candidateId", type: "string", nullable: false, description: "Target candidate ID" },
    ],
    examples: [
      {
        description: "Add automated screening note",
        input: { content: { kind: "literal", value: "Automated check passed for candidate." } },
      },
    ],
  },
  ui: {
    group: "Candidate",
    icon: "pencil",
    config: [{ key: "body", kind: "textarea", required: true, maxLength: 2000, placeholder: true }],
    bindings: [{ path: "noteId", labelKey: "bindings.outputs.noteId", example: "note_123" }],
  },
  publish: { requires: ["candidate"] },
  summarize: (input) => `Add note: ${input.body.slice(0, 80)}`,
  async run(input, ctx) {
    const { activityEvents, candidateNotes, candidates, db } = await import("@harly/db");
    const { effectiveTarget, loadTemplateValues } = await import("../support/runtime");
    const database = ctx.database ?? db;
    const target = effectiveTarget(ctx);
    const candidateId = target.candidateId;
    if (!candidateId) return { success: false, error: "No candidate in trigger payload." };
    const { values } = await loadTemplateValues(ctx, target);
    const body = interpolateTemplate(input.body, values);

    const [candidate] = await database
      .select({ id: candidates.id })
      .from(candidates)
      .where(
        and(
          eq(candidates.workspaceId, ctx.workspaceId),
          eq(candidates.id, candidateId),
          isNull(candidates.deletedAt),
        ),
      )
      .limit(1);
    if (!candidate) return { success: false, error: "Candidate not found." };

    const [existingNote] = await database
      .select({ id: candidateNotes.id })
      .from(candidateNotes)
      .where(
        and(
          eq(candidateNotes.workspaceId, ctx.workspaceId),
          eq(candidateNotes.workflowEffectId, ctx.effectKey),
        ),
      )
      .limit(1);
    if (existingNote) return { success: true, data: { noteId: existingNote.id, candidateId } };

    const { persistNoteAddedEvent, publishRecordEvents } = await import("@/server/events/record-events");
    const { note, events } = await database.transaction(async (tx) => {
      const [note] = await tx
        .insert(candidateNotes)
        .values({
          workspaceId: ctx.workspaceId,
          candidateId,
          authorId: ctx.actorUserId,
          body,
          workflowEffectId: ctx.effectKey,
        })
        .returning({ id: candidateNotes.id });

      await tx.insert(activityEvents).values({
        workspaceId: ctx.workspaceId,
        actorId: ctx.actorUserId,
        entityType: "candidate",
        entityId: candidateId,
        type: "note.added",
        metadata: { preview: body.slice(0, 100), source: "workflow" },
      });

      const events = note
        ? [
            await persistNoteAddedEvent(tx, {
              workspaceId: ctx.workspaceId,
              actorId: ctx.actorUserId,
              automationParentRunId: ctx.runId,
              candidateId,
              noteId: note.id,
              mentionedUserIds: [],
            }),
          ]
        : [];
      return { note, events };
    });
    await publishRecordEvents(events, { database, automationParentRunId: ctx.runId });

    return { success: true, data: { noteId: note?.id, candidateId } };
  },
});
