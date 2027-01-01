import { defineTrigger } from "../define";

export default defineTrigger({
  id: "document.signature_sent",
  raised: "during-run",
  tone: "outcome",
  provides: [],
  mayProvide: ["application", "candidate"],
});
