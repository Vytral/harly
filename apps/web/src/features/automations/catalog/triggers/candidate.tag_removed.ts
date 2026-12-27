import { defineTrigger } from "../define";
import { tagIdentity, tagSample } from "../support/trigger-tags";

/** No tag filter: the removed tag's row, and with it its label, is gone. */
export default defineTrigger({
  id: "candidate.tag_removed",
  tone: "candidate",
  provides: ["candidate"],
  filters: [],
  noSelfTrigger: true,
  identity: tagIdentity,
  sample: tagSample,
});
