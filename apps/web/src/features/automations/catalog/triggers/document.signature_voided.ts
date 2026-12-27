import { defineTrigger } from "../define";

export default defineTrigger({
  id: "document.signature_voided",
  tone: "outcome",
  provides: [],
  mayProvide: ["application", "candidate"],
});
