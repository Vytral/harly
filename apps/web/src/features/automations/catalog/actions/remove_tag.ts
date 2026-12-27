import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { defineAction } from "../define";
import { tagSchema, id } from "../support/schemas";

export default defineAction<z.infer<typeof tagSchema>>({
  id: "remove_tag",
  version: 1,
  label: "Remove candidate tag",
  schema: tagSchema,
  output: z.object({ candidateId: id, label: z.string().min(1) }).passthrough(),
  permission: "candidates:edit",
  category: "candidate",
  effect: "internal_write",
  candidateVisible: false,
  targetFields: ["candidateId"],
  outputFields: ["candidateId", "label"],
  integrationRequirements: [],
  simulation: {
    mode: "stateful",
    scenarios: ["success"],
    fixture: { candidateId: "sim-candidate-1", label: "simulated" },
  },
  manifest: {
    label: "Remove tag",
    description: "Detach a tag label from the candidate.",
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
        name: "label",
        type: "string",
        required: true,
        description: "Tag label to remove.",
        maxLength: 50,
        supportsBinding: true,
      },
    ],
    outputs: [
      { path: "candidateId", type: "string", nullable: false, description: "Candidate ID" },
      { path: "label", type: "string", nullable: false, description: "Removed tag label" },
    ],
    examples: [
      {
        description: "Remove pending-review tag",
        input: { label: { kind: "literal", value: "pending-review" } },
      },
    ],
  },
  ui: {
    group: "Candidate",
    icon: "trash",
    config: [{ key: "label", kind: "tag", required: true, maxLength: 50, placeholder: true }],
    bindings: [{ path: "label", labelKey: "bindings.outputs.removedTag", example: "onboarding" }],
  },
  publish: { requires: ["candidate"] },
  summarize: (input) => `Remove tag: ${input.label}`,
  async run(input, ctx) {
    const { candidateTags, candidates, db } = await import("@harly/db");
    const { effectiveTarget } = await import("../support/runtime");
    const database = ctx.database ?? db;
    const candidateId = effectiveTarget(ctx).candidateId;
    if (!candidateId) return { success: false, error: "No candidate in trigger payload." };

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

    const { persistTagEvent, publishRecordEvents } = await import("@/server/events/record-events");
    const events = await database.transaction(async (tx) => {
      const removed = await tx
        .delete(candidateTags)
        .where(
          and(
            eq(candidateTags.workspaceId, ctx.workspaceId),
            eq(candidateTags.candidateId, candidateId),
            eq(candidateTags.label, input.label),
          ),
        )
        .returning({ id: candidateTags.id });
      return Promise.all(
        removed.map((tag) =>
          persistTagEvent(tx, "candidate.tag_removed", {
            workspaceId: ctx.workspaceId,
            actorId: ctx.actorUserId,
            automationParentRunId: ctx.runId,
            candidateId,
            tagId: tag.id,
          }),
        ),
      );
    });
    await publishRecordEvents(events, { database, automationParentRunId: ctx.runId });

    return { success: true, data: { candidateId, label: input.label } };
  },
});
