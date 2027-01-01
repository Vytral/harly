import { defineReservedAction } from "../define";

export default defineReservedAction({
  id: "ai_summarize",
  ui: {
    group: "External",
    icon: "magic-wand",
    config: [],
  },
});
