-- Trigram indexes for the name-and-contact search (Cmd/Ctrl+K). One unindexed column in
-- that OR makes the whole query a scan. Like 0156 and 0176, never fails an upgrade.
DO $$
DECLARE
  trgm_schema text;
  definition record;
BEGIN
  SELECT n.nspname INTO trgm_schema
  FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';

  IF trgm_schema IS NULL THEN
    RAISE NOTICE 'pg_trgm is not installed; skipping contact search trigram indexes';
    RETURN;
  END IF;

  FOR definition IN
    SELECT * FROM (VALUES
      ('candidates_search_headline_trgm_idx', 'lower("headline")'),
      ('candidates_search_location_trgm_idx', 'lower("location")'),
      ('candidates_search_phone_trgm_idx',    'lower("phone")')
    ) AS t(index_name, expression)
  LOOP
    BEGIN
      EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON "candidates" USING gin ((%s) %I.gin_trgm_ops)',
        definition.index_name, definition.expression, trgm_schema);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'skipped trigram index %: %', definition.index_name, SQLERRM;
    END;
  END LOOP;
END $$;
