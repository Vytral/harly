import { defineTrigger } from "../define";

export default defineTrigger({
  id: "candidate.note_added",
  raised: "during-run",
  tone: "candidate",
  provides: ["candidate"],
  filters: [],
  noSelfTrigger: true,
  identity: (payload) => (typeof payload.noteId === "string" ? `note:${payload.noteId}` : null),
  sample: (records) => ({
    candidate: { id: records.candidateId },
    noteId: "sample-note",
    mentionedUserIds: [],
  }),
});
