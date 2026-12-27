import { defineTrigger } from "../define";

export default defineTrigger({
  id: "document.signature_changed",
  tone: "outcome",
  provides: [],
  mayProvide: ["application", "candidate"],
});
