-- Rollback for 002_rls.sql: back to the grants-only setup of 001.
-- Safe to run with either version of the site deployed.

BEGIN;

DROP POLICY IF EXISTS portal_reader_own_client  ON portal_snapshot;
DROP POLICY IF EXISTS portal_reader_own_client  ON portal_snapshot_history;
DROP POLICY IF EXISTS portal_writer_all_clients ON portal_snapshot;
DROP POLICY IF EXISTS portal_writer_append      ON portal_snapshot_history;

ALTER TABLE portal_snapshot         DISABLE ROW LEVEL SECURITY;
ALTER TABLE portal_snapshot_history DISABLE ROW LEVEL SECURITY;

ALTER TABLE contacts        DISABLE ROW LEVEL SECURITY;
ALTER TABLE enrollments     DISABLE ROW LEVEL SECURITY;
ALTER TABLE events          DISABLE ROW LEVEL SECURITY;
ALTER TABLE inbox_seen      DISABLE ROW LEVEL SECURITY;
ALTER TABLE sends           DISABLE ROW LEVEL SECURITY;
ALTER TABLE core_migrations DISABLE ROW LEVEL SECURITY;

COMMIT;
