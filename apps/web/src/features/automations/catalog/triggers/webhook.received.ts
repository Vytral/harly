import { defineTrigger } from "../define";

export default defineTrigger({
  id: "webhook.received",
  raised: "after-run",
  tone: "job",
  provides: [],
});
