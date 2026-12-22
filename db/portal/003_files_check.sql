-- Check for 003_files.sql. Paste into the Neon SQL editor (as the owner) after
-- running it. It changes nothing: everything is rolled back at the end.
-- Success: a notice "Files check passed". Failure: an error naming the check.

BEGIN;

INSERT INTO portal_files (client_slug, name, title, kind, content_type, body, sha256, updated_at) VALUES
  ('rls-check-a', 'x.csv', 't', 'log', 'text/csv', 'a', 's', now()),
  ('rls-check-b', 'x.csv', 't', 'log', 'text/csv', 'b', 's', now());
GRANT portal_reader TO neondb_owner;  -- rolled back below

DO $$
DECLARE n int;
BEGIN
  SET LOCAL ROLE portal_reader;

  PERFORM set_config('app.client_slug', 'rls-check-a', true);
  SELECT count(*) INTO n FROM portal_files WHERE client_slug = 'rls-check-a';
  IF n <> 1 THEN RAISE EXCEPTION 'client A cannot read its own file'; END IF;
  SELECT count(*) INTO n FROM portal_files WHERE client_slug <> 'rls-check-a';
  IF n <> 0 THEN RAISE EXCEPTION 'client A can see % other client file(s)', n; END IF;

  PERFORM set_config('app.client_slug', '', true);
  SELECT count(*) INTO n FROM portal_files;
  IF n <> 0 THEN RAISE EXCEPTION 'with no client set the reader sees % file(s)', n; END IF;

  BEGIN
    DELETE FROM portal_files;
    RAISE EXCEPTION 'the website role can delete files';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  RESET ROLE;
  RAISE NOTICE 'Files check passed';
END $$;

ROLLBACK;
