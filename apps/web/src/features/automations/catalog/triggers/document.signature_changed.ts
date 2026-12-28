import { defineTrigger } from "../define";

export default defineTrigger({
  id: "document.signature_changed",
  raised: "after-run",
  tone: "outcome",
  provides: [],
  mayProvide: ["application", "candidate"],
});
