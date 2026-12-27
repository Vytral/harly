import type { CandidateLinkPurpose } from "@harly/db";

import type { CandidateLinkPurposeHandler } from "./define";
import firstEntry from "./first-entry";

/** What `/c/<token>` can do. A new purpose is a new file and one line here. */
const handlers: CandidateLinkPurposeHandler[] = [firstEntry];

export const linkPurposeHandler = (purpose: CandidateLinkPurpose) =>
  handlers.find((handler) => handler.purpose === purpose);
