import "server-only";

import { sql, type SQL } from "drizzle-orm";

import type { db } from "@harly/db";

/**
 * Which candidate a queued email is addressed to, read from what the row itself
 * stores. Only ids decide: an address is used to confirm a candidate an id
 * already named, never to find one.
 */

export type OutboxSubject = { candidateId: string; applicationId: string | null };

type Row = { workspaceId: string; kind: string; payload: unknown; dedupeKey: string | null };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const IS_UUID = new RegExp(`^${UUID}$`, "i");

type Source = "application" | "candidate" | "offer" | "interview" | "invitation" | "dsar" | "envelope";
/** `address`: the recipient, when the kind can also be sent to someone else. */
type Ref = { source: Source; id: string; address?: string };

type Payload = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" && value ? value : null);
const id = (source: Source, value: unknown, address?: string): Ref | null =>
  typeof value === "string" && IS_UUID.test(value) ? { source, id: value.toLowerCase(), address } : null;
const keyId = (source: Source, key: string | null, prefix: string, address?: string): Ref | null =>
  id(source, key?.match(new RegExp(`^${prefix}:(${UUID})(?::|$)`, "i"))?.[1], address);

const byApplication = (payload: Payload) =>
  id("application", payload.applicationId) ?? id("candidate", payload.candidateId);
const byOffer = (payload: Payload) => id("offer", payload.offerId);
const byInterview = (payload: Payload, key: string | null) =>
  id("interview", payload.interviewId) ?? keyId("interview", key, "interview");
/** A signing email also goes to other signers and to the sender. */
const bySignature = (payload: Payload, key: string | null) => {
  const address = text(payload.recipientEmail);
  return address ? keyId("envelope", key, "(?:native|native-signature|native-notice)", address) : null;
};

/** Every email addressed to a candidate, and where its row names them. */
const CANDIDATE_KINDS: Record<string, (payload: Payload, key: string | null) => Ref | null> = {
  "application.received.candidate": byApplication,
  "application.repeated.candidate": byApplication,
  "pipeline.stage": byApplication,
  "pipeline.rejected": byApplication,
  "offer.extended": byOffer,
  "offer.reminder": byOffer,
  "offer.request.answered": byOffer,
  "offer.withdrawn": (payload, key) => byOffer(payload) ?? keyId("offer", key, "offer"),
  "interview.scheduled": byInterview,
  "interview.rescheduled": byInterview,
  "interview.canceled": byInterview,
  "interview.reminder": byInterview,
  "interview.link.ready": byInterview,
  "interview.invitation": (payload) => id("invitation", payload.invitationId),
  "candidate.bulk": byApplication,
  "candidate.entry.link": byApplication,
  "talent.consent.confirmed": (payload) => id("candidate", payload.candidateId),
  "talent.consent.reminder": (payload) => id("candidate", payload.candidateId),
  "survey.invitation": byApplication,
  "portal.email.change": byApplication,
  "privacy.request.received": (_payload, key) => keyId("dsar", key, "privacy-request"),
  "automation.email": (payload) => {
    const address = text(payload.to);
    return address ? id("candidate", payload.candidateId, address) : null;
  },
  "native.signature.invitation": bySignature,
  "native.signature.notice": bySignature,
};

export const CANDIDATE_EMAIL_KINDS: readonly string[] = Object.keys(CANDIDATE_KINDS);

type Executor = Pick<typeof db, "execute">;

const uuids = (values: string[]) =>
  sql.join(values.map((value) => sql`${value}::uuid`), sql`, `);

/**
 * The subject of each row, or null where none is certain. `lock` keeps a merge
 * or erasure from passing between this read and the caller's write.
 */
export async function outboxSubjects(
  rows: readonly Row[],
  database: Executor,
  { lock = false }: { lock?: boolean } = {},
): Promise<(OutboxSubject | null)[]> {
  const refs = rows.map(
    (row) => CANDIDATE_KINDS[row.kind]?.((row.payload ?? {}) as Payload, row.dedupeKey) ?? null,
  );
  if (refs.every((ref) => ref === null)) return rows.map(() => null);

  const wanted = (source: Source) => [
    ...new Set(refs.flatMap((ref) => (ref?.source === source ? [ref.id] : []))),
  ];
  type Found = { id: string; workspace_id: string; candidate_id: string | null; application_id: string | null };
  const found = new Map<string, Found>();
  const load = async (source: Source, query: (ids: string[]) => SQL) => {
    const ids = wanted(source);
    if (ids.length === 0) return;
    for (const row of (await database.execute(query(ids))) as unknown as Found[]) {
      found.set(`${source}:${row.id}`, row);
    }
  };
  await load("application", (ids) => sql`
    select id, workspace_id, candidate_id, id as application_id from applications where id in (${uuids(ids)})`);
  await load("offer", (ids) => sql`
    select id, workspace_id, candidate_id, application_id from offers where id in (${uuids(ids)})`);
  await load("interview", (ids) => sql`
    select id, workspace_id, candidate_id, application_id from interviews where id in (${uuids(ids)})`);
  await load("invitation", (ids) => sql`
    select id, workspace_id, candidate_id, application_id from interview_invitations where id in (${uuids(ids)})`);
  await load("dsar", (ids) => sql`
    select id, workspace_id, candidate_id, null as application_id from dsar_requests where id in (${uuids(ids)})`);
  await load("candidate", (ids) => sql`
    select id, workspace_id, id as candidate_id, null as application_id from candidates where id in (${uuids(ids)})`);
  await load("envelope", (ids) => sql`
    select distinct on (e.id) e.id, e.workspace_id,
      coalesce(o.candidate_id, linked_offer.candidate_id, a.candidate_id,
        case when d.target_type = 'candidate' then d.target_id end) as candidate_id,
      coalesce(o.application_id, linked_offer.application_id, a.id) as application_id
    from signature_envelopes e
    left join offers o on o.id = e.offer_id and o.workspace_id = e.workspace_id
    left join document_associations d on d.document_id = e.document_id and d.workspace_id = e.workspace_id
    left join applications a on d.target_type = 'application' and a.id = d.target_id and a.workspace_id = e.workspace_id
    left join offers linked_offer on d.target_type like 'offer%' and linked_offer.id = d.target_id
      and linked_offer.workspace_id = e.workspace_id
    where e.id in (${uuids(ids)})
    order by e.id, 3 nulls last, 4 nulls last`);

  // Merged records point to their survivor; an anonymized one is not written to again.
  const named = [...new Set([...found.values()].flatMap((row) => (row.candidate_id ? [row.candidate_id] : [])))];
  type Person = { origin: string; id: string; workspace_id: string; email: string; anonymized: boolean };
  const people = new Map<string, Person>();
  if (named.length > 0) {
    const chain = (await database.execute(sql`
      with recursive chain as (
        select id as origin, id, merged_into_id, 0 as depth from candidates where id in (${uuids(named)})
        union all
        select chain.origin, c.id, c.merged_into_id, chain.depth + 1
        from chain join candidates c on c.id = chain.merged_into_id where chain.depth < 10
      )
      select origin, id from chain where merged_into_id is null`)) as unknown as { origin: string; id: string }[];
    const survivors = [...new Set(chain.map((row) => row.id))];
    if (survivors.length > 0) {
      const records = (await database.execute(sql`
        select id, workspace_id, lower(email) as email, anonymized_at is not null as anonymized
        from candidates where id in (${uuids(survivors)}) ${lock ? sql`for share` : sql``}`)) as unknown as Person[];
      const byId = new Map(records.map((record) => [record.id, record]));
      for (const row of chain) {
        const record = byId.get(row.id);
        if (record) people.set(row.origin, record);
      }
    }
  }

  return rows.map((row, index) => {
    const ref = refs[index];
    const target = ref ? found.get(`${ref.source}:${ref.id}`) : undefined;
    if (!ref || !target?.candidate_id || target.workspace_id !== row.workspaceId) return null;
    const person = people.get(target.candidate_id);
    if (!person || person.workspace_id !== row.workspaceId || person.anonymized) return null;
    if (ref.address && ref.address.trim().toLowerCase() !== person.email) return null;
    return { candidateId: person.id, applicationId: target.application_id };
  });
}

/** The two columns of one row about to be inserted. */
export async function outboxSubjectColumns(row: Row, database: Executor) {
  const [subject] = await outboxSubjects([row], database);
  return { candidateId: subject?.candidateId ?? null, applicationId: subject?.applicationId ?? null };
}
