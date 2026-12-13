-- 002: Row-level security on every table in public.
--
-- Rollback: 002_rls_down.sql.
--
-- ORDER MATTERS. Deploy the site change that sets app.client_slug
-- (lib/portal/dashboard.ts) BEFORE running this. Run first, the old site code
-- reads without the setting, RLS returns no rows, and every client sees
-- "dashboard unavailable" until the deploy lands. The other order is safe: the
-- setting is harmless while RLS is off.
--
-- Run once against the Neon project as the owner role (neondb_owner), in the
-- Neon SQL editor. One transaction: it applies completely or not at all.
--
-- Who can see what afterwards:
--   portal_reader (the website)  -> SELECT only, and only rows whose
--                                   client_slug equals app.client_slug, which
--                                   the site sets per request from the
--                                   session-checked portal URL. Unset = no rows.
--   portal_writer (the pipeline) -> every client's snapshot: read, insert and
--                                   update the current one, insert history.
--   neondb_owner                 -> unchanged (it has BYPASSRLS).
--   any other role, including any future Neon Data API "anonymous" or
--   "authenticated" role         -> nothing: no policy names them.
--
-- The neon_auth schema belongs to Neon Auth and is managed by Neon; it is left
-- alone here.

BEGIN;

-- Client portal snapshots ---------------------------------------------------

ALTER TABLE portal_snapshot         ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_snapshot_history ENABLE ROW LEVEL SECURITY;

CREATE POLICY portal_reader_own_client ON portal_snapshot
  FOR SELECT TO portal_reader
  USING (client_slug = current_setting('app.client_slug', true));

CREATE POLICY portal_reader_own_client ON portal_snapshot_history
  FOR SELECT TO portal_reader
  USING (client_slug = current_setting('app.client_slug', true));

-- fenwright-watch sync: reads the current payload, upserts it, appends history.
CREATE POLICY portal_writer_all_clients ON portal_snapshot
  FOR ALL TO portal_writer
  USING (true) WITH CHECK (true);

CREATE POLICY portal_writer_append ON portal_snapshot_history
  FOR INSERT TO portal_writer
  WITH CHECK (true);

-- Parked outreach engine (branch tier1-core) --------------------------------
-- Owner-only today and holds contact data once in use. RLS with no policies
-- means only the owner (BYPASSRLS) can read or write, even if a grant is added
-- by mistake later.

ALTER TABLE contacts        ENABLE ROW LEVEL SECURITY;
ALTER TABLE enrollments     ENABLE ROW LEVEL SECURITY;
ALTER TABLE events          ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbox_seen      ENABLE ROW LEVEL SECURITY;
ALTER TABLE sends           ENABLE ROW LEVEL SECURITY;
ALTER TABLE core_migrations ENABLE ROW LEVEL SECURITY;

COMMIT;
