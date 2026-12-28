import "server-only";

import { db } from "@harly/db";

import { createLogger } from "@/lib/logger";

import type { CandidateLinkOutcome } from "./purposes/define";
import { linkPurposeHandler } from "./purposes";
import { consumeCandidateLink, readCandidateLink, revokeCandidateLinks } from "./service";

const log = createLogger("candidate-links");

class Refused extends Error {}

/**
 * Spends a link and does what it is for, in one transaction: a refusal or a
 * failure leaves it unspent. Null for anything that cannot be redeemed.
 */
export async function redeemCandidateLink(
  raw: string,
  form: FormData = new FormData(),
): Promise<CandidateLinkOutcome | null> {
  const found = await readCandidateLink(raw);
  const handler = found?.state === "valid" ? linkPurposeHandler(found.link.purpose) : undefined;
  if (!found || !handler) return null;
  const prepared = await handler.prepare(found.link, form);
  if (prepared === null) return null;
  let outcome: CandidateLinkOutcome;
  try {
    outcome = await db.transaction(async (tx) => {
      const link = await consumeCandidateLink(tx, raw, handler.purpose);
      if (!link) throw new Refused();
      const outcome = await handler.redeem(tx, link, prepared);
      if (!outcome) throw new Refused();
      // Its siblings (the same thing sent twice) end with it.
      if (link.candidateId && !handler.keepSiblings) {
        await revokeCandidateLinks(tx, {
          workspaceId: link.workspaceId,
          candidateId: link.candidateId,
          purposes: [link.purpose],
        });
      }
      return outcome;
    });
  } catch (error) {
    if (error instanceof Refused) return null;
    throw error;
  }
  await outcome.after?.().catch((error) => log.error({ error }, "candidate link follow-up failed"));
  return outcome;
}
