-- What prepare leaves behind, exercised with plain SQL, as any release would write it.
do $$
declare n int;
begin
  select count(*) into n from harly_rollback.journal where people && array['70000000-0000-4000-8000-000000000106'::uuid];
  if n = 0 then raise exception 'nothing was recorded as belonging to 106'; end if;

  update candidates set anonymized_at = now() where id = '70000000-0000-4000-8000-000000000106';
  delete from candidates where id = '70000000-0000-4000-8000-000000000105';
  select count(*) into n from harly_rollback.journal where people && array['70000000-0000-4000-8000-000000000105'::uuid, '70000000-0000-4000-8000-000000000106'::uuid];
  if n <> 0 then raise exception 'erasure or anonymisation left % journal rows', n; end if;
  select count(*) into n from application_drafts where email ~ 'asked@|forgotten@';
  if n <> 0 then raise exception 'erasure left % drafts', n; end if;

  update harly_rollback.journal set held_at = now() - interval '181 days' where op = 'delete';
  insert into cron_runs (job, run_id, status, duration_ms) values ('x', gen_random_uuid(), 'succeeded', 1);
  select count(*) into n from harly_rollback.journal where op = 'delete';
  if n <> 0 then raise exception '% held rows outlived their limit', n; end if;

  delete from organization where id = 'rb-ws';
  select count(*) into n from harly_rollback.journal where workspace_id = 'rb-ws';
  if n <> 0 then raise exception 'a deleted workspace left % rows', n; end if;
end $$;
