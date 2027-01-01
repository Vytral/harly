import { defineTrigger } from "../define";
import { identityOf, offerSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "offer.sent",
  raised: "during-run",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
  noSelfTrigger: true,
  identity: identityOf("offer"),
  sample: offerSample("sent"),
});
