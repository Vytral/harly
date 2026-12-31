import { defineTrigger } from "../define";
import { tagIdentity, tagSample } from "../support/trigger-tags";

export default defineTrigger({
  id: "candidate.tag_added",
  raised: "during-run",
  tone: "candidate",
  provides: ["candidate"],
  filters: ["tagLabel"],
  noSelfTrigger: true,
  // The event carries the tag's id; the filter is written with its label.
  async context({ workspaceId, payload, database }) {
    const candidateId = (payload.candidate as { id?: unknown } | undefined)?.id;
    if (typeof candidateId !== "string" || typeof payload.tagId !== "string") return {};
    const { and, eq } = await import("drizzle-orm");
    const { candidateTags } = await import("@harly/db");
    const [tag] = await database
      .select({ label: candidateTags.label })
      .from(candidateTags)
      .where(
        and(
          eq(candidateTags.workspaceId, workspaceId),
          eq(candidateTags.candidateId, candidateId),
          eq(candidateTags.id, payload.tagId),
        ),
      )
      .limit(1);
    return tag ? { match: { tagLabel: tag.label } } : {};
  },
  identity: tagIdentity,
  sample: tagSample,
});
