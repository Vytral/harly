import { defineTrigger } from "../define";

export default defineTrigger({
  id: "document.signature_changed",
  raised: "by-person",
  tone: "outcome",
  provides: [],
  mayProvide: ["application", "candidate"],
});
