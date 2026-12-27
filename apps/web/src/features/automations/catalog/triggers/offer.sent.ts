import { defineTrigger } from "../define";
import { identityOf, offerSample } from "../support/trigger-samples";

export default defineTrigger({
  id: "offer.sent",
  tone: "outcome",
  provides: ["application", "candidate", "job"],
  noSelfTrigger: true,
  identity: identityOf("offer"),
  sample: offerSample("sent"),
});
