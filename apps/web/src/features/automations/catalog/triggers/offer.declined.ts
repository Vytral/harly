import { defineTrigger } from "../define";

export default defineTrigger({
  id: "offer.declined",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
