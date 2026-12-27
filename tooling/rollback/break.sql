-- Makes `prepare` fail after it has already paused automations.
create function rollback_probe_fail() returns trigger language plpgsql as $$ begin raise exception 'injected'; end $$;
create trigger rollback_probe_fail before update on webhook_endpoints for each row execute function rollback_probe_fail();
