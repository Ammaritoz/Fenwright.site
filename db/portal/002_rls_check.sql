-- Two-client check for 002_rls.sql. Paste into the Neon SQL editor (as the
-- owner) after running the migration. It changes nothing: everything runs in
-- one transaction that is rolled back at the end, test rows included.
-- Success: a notice "RLS check passed". Failure: an error naming the check.

BEGIN;

INSERT INTO portal_snapshot (client_slug, generated_at, payload) VALUES
  ('rls-check-a', now(), '{}'), ('rls-check-b', now(), '{}');
GRANT portal_reader TO neondb_owner;  -- rolled back below

DO $$
DECLARE n int;
BEGIN
  SET LOCAL ROLE portal_reader;

  PERFORM set_config('app.client_slug', 'rls-check-a', true);
  SELECT count(*) INTO n FROM portal_snapshot WHERE client_slug = 'rls-check-a';
  IF n <> 1 THEN RAISE EXCEPTION 'client A cannot read its own row'; END IF;
  SELECT count(*) INTO n FROM portal_snapshot WHERE client_slug = 'rls-check-b';
  IF n <> 0 THEN RAISE EXCEPTION 'client A can read client B''s row'; END IF;
  SELECT count(*) INTO n FROM portal_snapshot WHERE client_slug <> 'rls-check-a';
  IF n <> 0 THEN RAISE EXCEPTION 'client A can see % other client row(s)', n; END IF;

  PERFORM set_config('app.client_slug', '', true);
  SELECT count(*) INTO n FROM portal_snapshot;
  IF n <> 0 THEN RAISE EXCEPTION 'with no client set the reader sees % row(s)', n; END IF;

  BEGIN
    PERFORM count(*) FROM contacts;
    RAISE EXCEPTION 'the website role can read contacts';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  RESET ROLE;
  RAISE NOTICE 'RLS check passed';
END $$;

ROLLBACK;
