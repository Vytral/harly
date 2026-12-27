import "server-only";

import { sql, type SQL } from "drizzle-orm";

import { applications, candidateRequests, candidates, offers } from "@harly/db";

/**
 * Whether an offer can still take an answer to a request: it is out or lapsed,
 * no later offer replaced it, its application is in progress and the person is
 * still on record. A stored `open` request on anything else reads as closed.
 * Correlates with `offers`.
 */
export function offerTakesAnswersSql(): SQL {
  return sql`(${offers.status} in ('sent', 'expired')
    and not exists (
      select 1 from ${offers} as newer
      where newer."application_id" = ${offers.applicationId}
        and newer."created_at" > ${offers.createdAt}
        and newer."status" in ('sent', 'accepted', 'declined', 'expired')
    )
    and exists (
      select 1 from ${candidates}
      where ${candidates.id} = ${offers.candidateId}
        and ${candidates.deletedAt} is null and ${candidates.anonymizedAt} is null
    ))`;
}

/** An offer with a request waiting for the team. Correlates with `offers`. */
export function offerHasOpenRequestSql(): SQL {
  return sql`(${offerTakesAnswersSql()}
    and exists (
      select 1 from ${applications}
      where ${applications.id} = ${offers.applicationId} and ${applications.status} = 'active'
    )
    and exists (
      select 1 from ${candidateRequests}
      where ${candidateRequests.offerId} = ${offers.id} and ${candidateRequests.status} = 'open'
    ))`;
}
