/** Test only: the whole of what adding an action takes, besides its messages. */
import { z } from "zod";

import { defineAction } from "../../define";

const schema = z.object({ note: z.string().min(1) });

export default defineAction<z.infer<typeof schema>>({
  id: "test_ping",
  version: 1,
  label: "Ping",
  schema,
  output: z.object({ pingId: z.string() }).passthrough(),
  summarize: (input) => `Ping: ${input.note}`,
  run: async () => ({ success: true, data: { pingId: "ping-1" } }),
  permission: "collab:write",
  category: "tasks",
  effect: "internal_write",
  candidateVisible: false,
  targetFields: [],
  outputFields: ["pingId"],
  integrationRequirements: [],
  simulation: { mode: "fixture", scenarios: ["success"], fixture: { pingId: "sim-ping-1" } },
  manifest: {
    label: "Ping",
    description: "Test entry.",
    targetPolicy: "trigger",
    inputs: [{ name: "note", type: "string", required: true, description: "Note", supportsBinding: true }],
    outputs: [{ path: "pingId", type: "string", nullable: false, description: "Ping id" }],
    examples: [{ description: "Ping", input: { note: { kind: "literal", value: "hi" } } }],
  },
  ui: {
    group: "Task",
    icon: "lightning",
    config: [{ key: "note", kind: "text", required: true }],
    bindings: [{ path: "pingId", labelKey: "bindings.outputs.result", example: "ping_1" }],
  },
  publish: { requires: ["candidate"] },
});
