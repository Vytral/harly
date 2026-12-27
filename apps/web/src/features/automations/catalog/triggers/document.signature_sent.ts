import { defineTrigger } from "../define";

export default defineTrigger({
  id: "document.signature_sent",
  tone: "outcome",
  provides: [],
  mayProvide: ["application", "candidate"],
});
