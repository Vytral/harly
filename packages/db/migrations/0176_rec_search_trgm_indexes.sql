-- Trigram indexes for candidate search over skills and employers
-- (candidates.search_text), note bodies and tag labels. Like
-- 0156_workspace_search_trgm_indexes, this must never fail an upgrade: search
-- works without them, only slower.
--
-- CREATE INDEX runs inside the migration transaction (not CONCURRENTLY), so it
-- blocks writes to candidates, candidate_notes and candidate_tags until the
-- whole upgrade commits. search_text is empty at this point, so only notes and
-- tags take measurable time: seconds up to several hundred thousand rows.
--
-- Queries must use exactly these expressions: search_text (stored lower-cased),
-- lower(body) and lower(label).

DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_trgm is unavailable; candidate search will run without trigram indexes (%)', SQLERRM;
END $$;
--> statement-breakpoint
DO $$
DECLARE
  trgm_schema text;
  definition record;
BEGIN
  SELECT n.nspname INTO trgm_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';

  IF trgm_schema IS NULL THEN
    RAISE NOTICE 'pg_trgm is not installed; skipping candidate search trigram indexes';
    RETURN;
  END IF;

  FOR definition IN
    SELECT * FROM (VALUES
      ('candidates_search_text_trgm_idx',  'candidates',      '"search_text"'),
      ('candidate_notes_body_trgm_idx',    'candidate_notes', 'lower("body")'),
      ('candidate_tags_label_trgm_idx',    'candidate_tags',  'lower("label")')
    ) AS t(index_name, table_name, expression)
  LOOP
    BEGIN
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON %I USING gin ((%s) %I.gin_trgm_ops)',
        definition.index_name, definition.table_name, definition.expression, trgm_schema
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'skipped trigram index %: %', definition.index_name, SQLERRM;
    END;
  END LOOP;
END $$;
