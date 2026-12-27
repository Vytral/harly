import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.status_changed",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
});
