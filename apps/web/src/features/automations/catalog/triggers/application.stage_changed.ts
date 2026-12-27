import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.stage_changed",
  tone: "stage",
  provides: ["application", "candidate", "job"],
});
