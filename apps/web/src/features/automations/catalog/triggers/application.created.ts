import { defineTrigger } from "../define";

export default defineTrigger({
  id: "application.created",
  tone: "apply",
  provides: ["application", "candidate", "job"],
});
