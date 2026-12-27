-- Synthetic data of every shape 0.7.0 can write that a 0.6.x release might misread.
-- Each block is named after the package that writes it; add a block when a package
-- adds a shape. Ids are fixed so the probes can find the rows.
--
--   uuid prefix 7: rows the probes read by id.

insert into organization (id, name, slug, created_at) values ('rb-ws', 'Rollback Works', 'rollback-works', now());
insert into "user" (id, name, email, email_verified) values
  ('rb-owner', 'Owner Person', 'owner@rollback.invalid-mail.test', true),
  ('rb-other', 'Other Person', 'other@rollback.invalid-mail.test', true);
insert into member (id, organization_id, user_id, role, created_at) values
  ('rb-m1', 'rb-ws', 'rb-owner', 'owner', now()),
  ('rb-m2', 'rb-ws', 'rb-other', 'member', now());

-- COM: a stage email rule that means "never/ask". Losing it makes 0.6.x email candidates.
insert into workspace_settings (organization_id, stage_email_policy, stage_email_delay_minutes,
    application_received_email, review_rejection_hold_minutes, candidate_sender_mode, candidate_sender_name,
    accommodation_contact_text, talent_consent_months, candidate_withdraw_enabled, data_retention_enabled)
  values ('rb-ws', 'never', 30, false, 60, 'workspace', 'Rollback Talent', 'Tell us what you need', 12, true, true);

insert into jobs (id, workspace_id, title, slug, employment_type, workplace_type, description, created_by_id, status, stage_email_mode)
  values ('70000000-0000-4000-8000-000000000001', 'rb-ws', 'Field Engineer', 'field-engineer', 'full_time', 'remote', 'Synthetic role', 'rb-owner', 'open', null),
         ('70000000-0000-4000-8000-000000000002', 'rb-ws', 'Asking Job', 'asking-job', 'full_time', 'remote', 'Synthetic role', 'rb-owner', 'open', 'ask');

insert into job_stages (id, workspace_id, job_id, name, "order", kind, email_mode) values
  ('70000000-0000-4000-8000-000000000011', 'rb-ws', '70000000-0000-4000-8000-000000000001', 'Applied', 0, 'applied', null),
  ('70000000-0000-4000-8000-000000000012', 'rb-ws', '70000000-0000-4000-8000-000000000001', 'Interview', 1, 'interview', 'never'),
  ('70000000-0000-4000-8000-000000000013', 'rb-ws', '70000000-0000-4000-8000-000000000001', 'Offer', 2, 'offer', 'automatic'),
  ('70000000-0000-4000-8000-000000000014', 'rb-ws', '70000000-0000-4000-8000-000000000001', 'Rejected', 3, 'rejected', null),
  ('70000000-0000-4000-8000-000000000021', 'rb-ws', '70000000-0000-4000-8000-000000000002', 'Applied', 0, 'applied', null),
  ('70000000-0000-4000-8000-000000000022', 'rb-ws', '70000000-0000-4000-8000-000000000002', 'Interview', 1, 'interview', null);

insert into candidates (id, workspace_id, first_name, last_name, email, earliest_start_date, notice_period) values
  ('70000000-0000-4000-8000-000000000101', 'rb-ws', 'Nullscore', 'Person', 'nullscore@rollback.invalid-mail.test', '2027-03-01', '1 month'),
  ('70000000-0000-4000-8000-000000000102', 'rb-ws', 'Scored', 'Person', 'scored@rollback.invalid-mail.test', null, null),
  ('70000000-0000-4000-8000-000000000103', 'rb-ws', 'Held', 'Person', 'held@rollback.invalid-mail.test', null, null),
  ('70000000-0000-4000-8000-000000000104', 'rb-ws', 'Gone', 'Person', 'gone@rollback.invalid-mail.test', null, null),
  ('70000000-0000-4000-8000-000000000105', 'rb-ws', 'Asked', 'Person', 'asked@rollback.invalid-mail.test', null, null);

insert into applications (id, workspace_id, candidate_id, job_id, current_stage_id, status) values
  ('70000000-0000-4000-8000-000000000201', 'rb-ws', '70000000-0000-4000-8000-000000000101', '70000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000011', 'active'),
  ('70000000-0000-4000-8000-000000000202', 'rb-ws', '70000000-0000-4000-8000-000000000102', '70000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000011', 'active'),
  ('70000000-0000-4000-8000-000000000203', 'rb-ws', '70000000-0000-4000-8000-000000000103', '70000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000014', 'rejected'),
  ('70000000-0000-4000-8000-000000000204', 'rb-ws', '70000000-0000-4000-8000-000000000104', '70000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000011', 'withdrawn'),
  ('70000000-0000-4000-8000-000000000205', 'rb-ws', '70000000-0000-4000-8000-000000000105', '70000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000021', 'active');

-- EVA: null score, needs_information, new verdicts, private criterion, human review.
insert into evaluation_rubrics (id, workspace_id, job_id, version, status, config_hash, publish_criteria)
  values ('70000000-0000-4000-8000-000000000301', 'rb-ws', '70000000-0000-4000-8000-000000000001', 1, 'active', 'rbhash', false);
insert into evaluation_criteria (rubric_id, key, label, type, weight, is_private, description, position)
  values ('70000000-0000-4000-8000-000000000301', 'secret', 'PRIVATE-LABEL-CANARY', 'skill', 50, true, 'PRIVATE-GUIDANCE-CANARY', 0);
insert into ai_evaluations (id, workspace_id, candidate_id, application_id, job_id, provider, model_id, recommendation, score, summary, strengths, gaps, criteria, input_warnings) values
  ('70000000-0000-4000-8000-000000000401', 'rb-ws', '70000000-0000-4000-8000-000000000101', '70000000-0000-4000-8000-000000000201', '70000000-0000-4000-8000-000000000001', 'test', 'test-model', 'needs_information', null, 'Not enough to score', '[]', '[]', '[]', '[{"code":"no_resume"}]'),
  ('70000000-0000-4000-8000-000000000402', 'rb-ws', '70000000-0000-4000-8000-000000000102', '70000000-0000-4000-8000-000000000202', '70000000-0000-4000-8000-000000000001', 'test', 'test-model', 'yes', 82, 'Good fit', '[]', '[]', '[]', null);
insert into evaluation_criterion_results (evaluation_id, criterion_key, label, status, score, weight, evidence, confidence, quote_verified) values
  ('70000000-0000-4000-8000-000000000401', 'secret', 'PRIVATE-LABEL-CANARY', 'insufficient_evidence', null, 50, null, null, false),
  ('70000000-0000-4000-8000-000000000401', 'na', 'Not applicable one', 'not_applicable', null, 0, null, null, null),
  ('70000000-0000-4000-8000-000000000402', 'secret', 'PRIVATE-LABEL-CANARY', 'met', 90, 50, 'quote', 0.9, true);
insert into hiring_decisions (workspace_id, application_id, outcome, rationale) values
  ('rb-ws', '70000000-0000-4000-8000-000000000203', 'do_not_proceed', 'synthetic');

-- AUT: graphs using pieces 0.6.x does not know, plus one that reads a null score.
insert into workflow_definitions (id, workspace_id, name, trigger_event, trigger, enabled, status, engine_version, published_version_id, created_by_id, reentry_policy) values
  ('70000000-0000-4000-8000-000000000501', 'rb-ws', 'uses new action', 'application.stage_changed', '{"event":"application.stage_changed"}', true, 'published', 2, '70000000-0000-4000-8000-000000000601', 'rb-owner', '{"scope":"application","mode":"once"}'),
  ('70000000-0000-4000-8000-000000000502', 'rb-ws', 'uses new node mode', 'application.stage_changed', '{"event":"application.stage_changed"}', true, 'published', 2, '70000000-0000-4000-8000-000000000602', 'rb-owner', null),
  ('70000000-0000-4000-8000-000000000503', 'rb-ws', 'uses new operator', 'candidate.updated', '{"event":"candidate.updated"}', true, 'published', 2, '70000000-0000-4000-8000-000000000603', 'rb-owner', null),
  ('70000000-0000-4000-8000-000000000504', 'rb-ws', 'uses new condition field', 'candidate.created', '{"event":"candidate.created"}', true, 'published', 2, '70000000-0000-4000-8000-000000000604', 'rb-owner', null),
  ('70000000-0000-4000-8000-000000000505', 'rb-ws', 'tag low score', 'evaluation.completed', '{"event":"evaluation.completed"}', true, 'published', 2, '70000000-0000-4000-8000-000000000605', 'rb-owner', null),
  ('70000000-0000-4000-8000-000000000506', 'rb-ws', 'uses new trigger', 'candidate.tag_added', '{"event":"candidate.tag_added"}', true, 'published', 2, '70000000-0000-4000-8000-000000000606', 'rb-owner', null),
  ('70000000-0000-4000-8000-000000000507', 'rb-ws', 'plain 0.6 recipe', 'application.stage_changed', '{"event":"application.stage_changed"}', true, 'published', 2, '70000000-0000-4000-8000-000000000607', 'rb-owner', null);

insert into workflow_definition_versions (id, workspace_id, workflow_id, version, name, trigger_event, trigger, conditions, actions, schema_version, graph, published_at, created_by_id, published_by_id)
select v.vid::uuid, 'rb-ws', v.wid::uuid, 1, v.name, v.ev, jsonb_build_object('event', v.ev), '[]', '[]', 2, v.graph::jsonb, now(), 'rb-owner', 'rb-owner'
from (values
  ('70000000-0000-4000-8000-000000000601', '70000000-0000-4000-8000-000000000501', 'a', 'application.stage_changed',
   '{"schemaVersion":2,"entryNodeId":"t","nodes":[{"id":"t","type":"trigger","event":"application.stage_changed"},{"id":"a","type":"action","actionType":"assign_owner","input":{}},{"id":"z","type":"end"}],"edges":[{"id":"e","source":"t","port":"next","target":"a"},{"id":"x1","source":"a","port":"success","target":"z"}]}'),
  ('70000000-0000-4000-8000-000000000602', '70000000-0000-4000-8000-000000000502', 'b', 'application.stage_changed',
   '{"schemaVersion":2,"entryNodeId":"t","nodes":[{"id":"t","type":"trigger","event":"application.stage_changed"},{"id":"d","type":"delay","mode":"until","until":{"kind":"literal","value":"2027-03-01"}},{"id":"z","type":"end"}],"edges":[{"id":"e","source":"t","port":"next","target":"d"},{"id":"x1","source":"d","port":"elapsed","target":"z"}]}'),
  ('70000000-0000-4000-8000-000000000603', '70000000-0000-4000-8000-000000000503', 'c', 'candidate.updated',
   '{"schemaVersion":2,"entryNodeId":"t","nodes":[{"id":"t","type":"trigger","event":"candidate.updated"},{"id":"c","type":"condition","tree":[{"type":"leaf","field":{"kind":"candidate","path":"createdAt"},"op":"within_last","value":"3d"}]},{"id":"z","type":"end"}],"edges":[{"id":"e","source":"t","port":"next","target":"c"},{"id":"x1","source":"c","port":"true","target":"z"},{"id":"x2","source":"c","port":"false","target":"z"}]}'),
  ('70000000-0000-4000-8000-000000000604', '70000000-0000-4000-8000-000000000504', 'd', 'candidate.created',
   '{"schemaVersion":2,"entryNodeId":"t","nodes":[{"id":"t","type":"trigger","event":"candidate.created"},{"id":"c","type":"condition","tree":[{"type":"leaf","field":{"kind":"candidate","path":"importedFrom"},"op":"is_empty","value":null}]},{"id":"a","type":"action","actionType":"add_tag","input":{"label":{"kind":"literal","value":"ran-on-old"}}},{"id":"z","type":"end"}],"edges":[{"id":"e","source":"t","port":"next","target":"c"},{"id":"f","source":"c","port":"true","target":"a"},{"id":"x1","source":"c","port":"false","target":"z"},{"id":"x2","source":"a","port":"success","target":"z"}]}'),
  ('70000000-0000-4000-8000-000000000605', '70000000-0000-4000-8000-000000000505', 'e', 'evaluation.completed',
   '{"schemaVersion":2,"entryNodeId":"t","nodes":[{"id":"t","type":"trigger","event":"evaluation.completed"},{"id":"c","type":"condition","tree":[{"type":"leaf","field":{"kind":"ai","path":"score"},"op":"lt","value":50}]},{"id":"a","type":"action","actionType":"add_tag","input":{"label":{"kind":"literal","value":"low-score"}}},{"id":"z","type":"end"}],"edges":[{"id":"e","source":"t","port":"next","target":"c"},{"id":"f","source":"c","port":"true","target":"a"},{"id":"x1","source":"c","port":"false","target":"z"},{"id":"x2","source":"a","port":"success","target":"z"}]}'),
  ('70000000-0000-4000-8000-000000000606', '70000000-0000-4000-8000-000000000506', 'f', 'candidate.tag_added',
   '{"schemaVersion":2,"entryNodeId":"t","nodes":[{"id":"t","type":"trigger","event":"candidate.tag_added"},{"id":"z","type":"end"}],"edges":[{"id":"x1","source":"t","port":"next","target":"z"}]}'),
  ('70000000-0000-4000-8000-000000000607', '70000000-0000-4000-8000-000000000507', 'g', 'application.stage_changed',
   '{"schemaVersion":2,"entryNodeId":"t","nodes":[{"id":"t","type":"trigger","event":"application.stage_changed"},{"id":"a","type":"action","actionType":"add_tag","input":{"label":{"kind":"literal","value":"plain-ran"}}},{"id":"z","type":"end"}],"edges":[{"id":"e","source":"t","port":"next","target":"a"},{"id":"x1","source":"a","port":"success","target":"z"}]}')
) as v(vid, wid, name, ev, graph);

-- Queued domain events: a new name, a null score, and an ordinary one behind them.
insert into domain_event_outbox (id, event_id, workspace_id, event_name, event_version, schema_version, payload, created_at) overriding system value values
  (900001, '70000000-0000-4000-8000-000000000a01', 'rb-ws', 'candidate.tag_added', 1, 1, '{"candidate":{"id":"70000000-0000-4000-8000-000000000102"},"tag":"x"}', now() - interval '5 minutes'),
  (900002, '70000000-0000-4000-8000-000000000a02', 'rb-ws', 'evaluation.completed', 1, 1, '{"application":{"id":"70000000-0000-4000-8000-000000000201","jobId":"70000000-0000-4000-8000-000000000001","candidateId":"70000000-0000-4000-8000-000000000101"},"candidate":{"id":"70000000-0000-4000-8000-000000000101"},"evaluation":{"id":"70000000-0000-4000-8000-000000000401","score":null,"recommendation":"needs_information"}}', now() - interval '4 minutes'),
  (900003, '70000000-0000-4000-8000-000000000a03', 'rb-ws', 'application.stage_changed', 1, 1, '{"application":{"id":"70000000-0000-4000-8000-000000000202","jobId":"70000000-0000-4000-8000-000000000001","candidateId":"70000000-0000-4000-8000-000000000102"},"fromStageId":"70000000-0000-4000-8000-000000000011","toStageId":"70000000-0000-4000-8000-000000000012"}', now() - interval '3 minutes');

-- COM/REC: queued mail. One held rejection (review session, minutes), one kind 0.6.x
-- does not know, one stage email queued for automatic mode (grace period).
insert into email_outbox (id, workspace_id, kind, payload, dedupe_key, send_at, candidate_id, application_id) values
  ('70000000-0000-4000-8000-000000000701', 'rb-ws', 'pipeline.rejected', '{"candidateEmail":"held@rollback.invalid-mail.test","candidateName":"Held Person","applicationId":"70000000-0000-4000-8000-000000000203","jobTitle":"Field Engineer","stageId":"70000000-0000-4000-8000-000000000014","workspaceName":"Rollback Works","type":"rejected"}', 'rb-held', now() + interval '1 hour', '70000000-0000-4000-8000-000000000103', '70000000-0000-4000-8000-000000000203'),
  ('70000000-0000-4000-8000-000000000702', 'rb-ws', 'interview.invitation', '{"candidateEmail":"asked@rollback.invalid-mail.test","applicationId":"70000000-0000-4000-8000-000000000205"}', 'rb-newkind', null, '70000000-0000-4000-8000-000000000105', '70000000-0000-4000-8000-000000000205'),
  ('70000000-0000-4000-8000-000000000703', 'rb-ws', 'team.digest', '{"to":"owner@rollback.invalid-mail.test"}', 'rb-digest', null, null, null);

-- CAN: consent types, portal links, drafts, alerts, requests, surveys.
insert into consent_records (workspace_id, candidate_id, consent_type, consent_text, granted)
  values ('rb-ws', '70000000-0000-4000-8000-000000000104', 'talent_pool', 'Keep me in mind', true);
insert into talent_consents (workspace_id, candidate_id, purpose, text_version, text_hash, locale, source, expires_at)
  values ('rb-ws', '70000000-0000-4000-8000-000000000104', 'talent_pool', '1', 'h', 'en', 'portal', now() + interval '1 year');
insert into candidate_links (workspace_id, candidate_id, purpose, token_hash, expires_at)
  values ('rb-ws', '70000000-0000-4000-8000-000000000104', 'first_entry', repeat('a', 64), now() + interval '1 day');
insert into application_drafts (workspace_id, job_id, email, email_hash, data, expires_at)
  values ('rb-ws', '70000000-0000-4000-8000-000000000001', 'gone@rollback.invalid-mail.test', 'h', '{"name":"Gone Person"}', now() + interval '7 days');
insert into job_alert_subscriptions (workspace_id, email, email_hash)
  values ('rb-ws', 'gone@rollback.invalid-mail.test', 'h');
insert into candidate_survey_invites (workspace_id, application_id, send_after)
  values ('rb-ws', '70000000-0000-4000-8000-000000000204', now() + interval '1 day');

-- REC: team views, follow-up tasks, notification kinds, preferences.
insert into saved_views (workspace_id, user_id, surface, name, query, visibility)
  values ('rb-ws', 'rb-owner', 'candidates', 'Team shortlist', 'stage=x', 'workspace');
insert into tasks (workspace_id, title, owner_id, created_by_id, kind, wake_on, candidate_id)
  values ('rb-ws', 'Follow up with Scored', 'rb-owner', 'rb-owner', 'follow_up', 'candidate_reply', '70000000-0000-4000-8000-000000000102');
insert into notifications (workspace_id, user_id, type, title)
  values ('rb-ws', 'rb-owner', 'feedback_requested', 'Feedback requested');
insert into notification_preferences (workspace_id, user_id, categories)
  values ('rb-ws', 'rb-owner', '{"applications":{"email":"off"}}');

-- ENT: a self-booked interview with its invitation and an Outlook sync waiting.
insert into interviews (id, workspace_id, application_id, job_id, candidate_id, scheduled_at, buffer_before_mins)
  values ('70000000-0000-4000-8000-000000000801', 'rb-ws', '70000000-0000-4000-8000-000000000202', '70000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000102', now() + interval '2 days', 15);
insert into interview_invitations (workspace_id, application_id, candidate_id, job_id, rules, status, expires_at, interview_id)
  values ('rb-ws', '70000000-0000-4000-8000-000000000202', '70000000-0000-4000-8000-000000000102', '70000000-0000-4000-8000-000000000001', '{"v":1}', 'booked', now() + interval '2 days', '70000000-0000-4000-8000-000000000801');
insert into interview_syncs (id, workspace_id, interview_id, provider, status)
  values ('70000000-0000-4000-8000-000000000802', 'rb-ws', '70000000-0000-4000-8000-000000000801', 'outlook_calendar', 'pending');

-- INT: a finished import, one holding a source credential past its lifetime, new key scopes, webhook filters.
insert into import_runs (id, workspace_id, source, status, credentials_ciphertext, credentials_iv, credentials_tag, credentials_expire_at)
  values ('70000000-0000-4000-8000-000000000901', 'rb-ws', 'greenhouse', 'needs_auth', 'CREDENTIAL-CANARY', 'iv', 'tag', now() - interval '1 hour');
insert into import_items (workspace_id, run_id, entity, external_id, candidate_email, data)
  values ('rb-ws', '70000000-0000-4000-8000-000000000901', 'candidate', 'rb-1', 'staged@rollback.invalid-mail.test', '{"values":{}}');
insert into api_keys (id, workspace_id, name, type, prefix, last4, hashed_key, scopes)
  values ('70000000-0000-4000-8000-000000000902', 'rb-ws', 'new scopes', 'secret', 'sk_rb', 'abcd', 'rb-hash', '["members:read","candidates:read"]');
insert into webhook_endpoints (id, workspace_id, url, events, secret_ciphertext, secret_iv, secret_tag, paused_at, filters)
  values ('70000000-0000-4000-8000-000000000903', 'rb-ws', 'https://hooks.rollback.invalid/x', '["candidate.created"]', 'c', 'i', 't', now(), '{"jobIds":["70000000-0000-4000-8000-000000000001"]}');

-- REC: the held rejection as the review session records it (portal masking reads this).
insert into activity_events (workspace_id, entity_type, entity_id, type, metadata) values
  ('rb-ws', 'application', '70000000-0000-4000-8000-000000000203', 'application.rejected',
   jsonb_build_object('candidateNoticeAt', now() + interval '1 hour', 'emailEventId', 'rb-held-event',
                      'previousUpdatedAt', now() - interval '1 day'));
update email_outbox set dedupe_key = 'pipeline:rb-held-event' where id = '70000000-0000-4000-8000-000000000701';

insert into domain_event_outbox (id, event_id, workspace_id, event_name, event_version, schema_version, payload, created_at) overriding system value values
  (900004, '70000000-0000-4000-8000-000000000a04', 'rb-ws', 'candidate.updated', 1, 1, '{"candidate":{"id":"70000000-0000-4000-8000-000000000102"}}', now() - interval '2 minutes'),
  (900005, '70000000-0000-4000-8000-000000000a05', 'rb-ws', 'candidate.created', 1, 1, '{"candidate":{"id":"70000000-0000-4000-8000-000000000105"}}', now() - interval '1 minute');

-- CAN: address-keyed rows of someone 0.6 will erase; they must not come back.
insert into application_drafts (workspace_id, job_id, email, email_hash, data, expires_at)
  values ('rb-ws', '70000000-0000-4000-8000-000000000001', 'asked@rollback.invalid-mail.test', 'h2', '{}', now() + interval '7 days');
