-- Fails if anything about the two people 0.6 erased or anonymised is left, or came back.
do $$
declare
  gone text := '000000000105|000000000106|000000000205|000000000206|asked@rollback|forgotten@rollback|SUMMARY-OF-|QUOTE-OF-';
  left_over int := 0;
begin
  if to_regclass('harly_rollback.journal') is not null then
    select count(*) into left_over from harly_rollback.journal where before::text ~ gone or coalesce(after::text, '') ~ gone;
    if left_over > 0 then raise exception 'journal still holds % rows about erased people', left_over; end if;
  end if;
  select (select count(*) from ai_evaluations t where to_jsonb(t)::text ~ gone)
       + (select count(*) from evaluation_criterion_results t where to_jsonb(t)::text ~ gone)
       + (select count(*) from application_drafts t where to_jsonb(t)::text ~ gone)
       + (select count(*) from email_outbox t where kind = 'interview.invitation' and to_jsonb(t)::text ~ gone)
       + (select count(*) from domain_event_outbox t where event_name = 'candidate.merged' and to_jsonb(t)::text ~ gone)
    into left_over;
  if left_over > 0 then raise exception '% rows about erased people are back', left_over; end if;
  select count(*) into left_over from candidates where anonymized_at is not null and search_text is not null;
  if left_over > 0 then raise exception '% anonymised people still have searchable text', left_over; end if;
end $$;
