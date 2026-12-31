import { defineTrigger } from "../define";
import { identityOf, offerSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "offer.expired",
  raised: "after-run",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
  noSelfTrigger: true,
  identity: identityOf("offer"),
  sample: offerSample("expired", { reason: "expiry" }),
});
