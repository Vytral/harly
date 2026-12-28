import { defineTrigger } from "../define";
import { deliveryFailureSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "email.delivery_failed",
  raised: "after-run",
  tone: "candidate",
  provides: ["candidate", "application"],
  noSelfTrigger: true,
  sample: deliveryFailureSample,
});
