import { defineTrigger } from "../define";
import { deliveryFailureSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "email.delivery_failed",
  tone: "candidate",
  provides: ["candidate", "application"],
  noSelfTrigger: true,
  sample: deliveryFailureSample,
});
