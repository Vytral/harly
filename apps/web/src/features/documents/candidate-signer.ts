import "server-only";

import { and, asc, eq, inArray, sql } from "drizzle-orm";

import {
  candidates,
  db,
  documents,
  member,
  signatureEnvelopes,
  signatureRecipients,
  user,
} from "@harly/db";

export type CandidateSigner = { recipientId: string; linkExpiresAt: Date | null };

/**
 * For each of these documents, the open signature that is the candidate's to
 * give now. A document stays `pending` until everyone has signed, so its status
 * alone does not say whose turn it is: after the candidate signs, the invited
 * signer is a colleague of the recruiter.
 *
 * The candidate is the invited signer with their email address. A document with
 * a single signer who is not a team member also counts, because the candidate
 * may have changed address (or been merged) since it was sent.
 */
export async function findCandidateSigners(input: {
  workspaceId: string;
  candidateId: string;
  documentIds: readonly string[];
}): Promise<Map<string, CandidateSigner>> {
  if (input.documentIds.length === 0) return new Map();
  const rows = await db
    .select({
      documentId: documents.id,
      recipientId: signatureRecipients.id,
      linkExpiresAt: signatureRecipients.linkExpiresAt,
    })
    .from(documents)
    .innerJoin(
      signatureEnvelopes,
      and(
        eq(signatureEnvelopes.id, documents.signatureEnvelopeRefId),
        eq(signatureEnvelopes.workspaceId, input.workspaceId),
        eq(signatureEnvelopes.status, "sent"),
      ),
    )
    .innerJoin(
      signatureRecipients,
      and(
        eq(signatureRecipients.envelopeId, signatureEnvelopes.id),
        eq(signatureRecipients.workspaceId, input.workspaceId),
        eq(signatureRecipients.role, "signer"),
        eq(signatureRecipients.status, "sent"),
      ),
    )
    .innerJoin(
      candidates,
      and(eq(candidates.id, input.candidateId), eq(candidates.workspaceId, input.workspaceId)),
    )
    .where(
      and(
        eq(documents.workspaceId, input.workspaceId),
        inArray(documents.id, [...input.documentIds]),
        eq(documents.status, "active"),
        eq(documents.signatureStatus, "pending"),
        eq(documents.signatureProvider, "native"),
        sql`(
          lower(${signatureRecipients.email}) = lower(${candidates.email})
          or (
            (
              select count(*) from "signature_recipients" signer
              where signer."envelope_id" = ${signatureEnvelopes.id} and signer."role" = 'signer'
            ) = 1
            and not exists (
              select 1 from ${member} inner join ${user} on ${user.id} = ${member.userId}
              where ${member.organizationId} = ${input.workspaceId}
                and lower(${user.email}) = lower(${signatureRecipients.email})
            )
          )
        )`,
      ),
    )
    .orderBy(asc(signatureRecipients.routingOrder));
  return new Map(
    rows.map(({ documentId, ...signer }) => [documentId, signer]),
  );
}
