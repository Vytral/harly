-- With the triggers off, restore alone must still refuse to bring these people back.
alter table candidates disable trigger harly_rollback_erased;
alter table candidates disable trigger harly_rollback_anonymized;
delete from candidates where id = '70000000-0000-4000-8000-000000000105';
update candidates set anonymized_at = now(), email = 'redacted@anonymized.invalid' where id = '70000000-0000-4000-8000-000000000106';
-- Without the triggers these address-keyed rows are not reached; not under test here.
delete from application_drafts where email ~ 'asked@|forgotten@';
