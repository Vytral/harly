import { defineTrigger } from "../define";

export default defineTrigger({
  id: "offer.declined",
  raised: "by-person",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
