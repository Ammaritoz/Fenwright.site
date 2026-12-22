-- 003: Files the client can download from the portal's Documents page.
--
-- Written by fenwright-watch (portalfiles.py, sent by `fenwright-watch sync`),
-- read by the portal (lib/portal/files.ts): the decision log, the decisions,
-- each product's parts list (CycloneDX and SPDX), and questionnaire answers a
-- person at Fenwright has released. No firmware.
--
-- Rollback: 003_files_down.sql. Check afterwards: 003_files_check.sql.
--
-- Safe in any order with the deploys: until this has run, the portal shows no
-- downloads and the sync says the table is missing. Nothing else is affected.
--
-- Run once against the Neon project as the owner role (neondb_owner), in the
-- Neon SQL editor. One transaction: it applies completely or not at all.

BEGIN;

CREATE TABLE portal_files (
  client_slug  TEXT        NOT NULL,
  name         TEXT        NOT NULL,
  title        TEXT        NOT NULL,
  kind         TEXT        NOT NULL,
  content_type TEXT        NOT NULL,
  body         BYTEA       NOT NULL,
  sha256       TEXT        NOT NULL,
  updated_at   TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (client_slug, name)
);

-- The pipeline also deletes: a product that is gone takes its files with it.
GRANT SELECT, INSERT, UPDATE, DELETE ON portal_files TO portal_writer;
GRANT SELECT ON portal_files TO portal_reader;

-- Same rules as 002: the website sees one client's rows, named per request.
ALTER TABLE portal_files ENABLE ROW LEVEL SECURITY;

CREATE POLICY portal_reader_own_client ON portal_files
  FOR SELECT TO portal_reader
  USING (client_slug = current_setting('app.client_slug', true));

CREATE POLICY portal_writer_all_clients ON portal_files
  FOR ALL TO portal_writer
  USING (true) WITH CHECK (true);

COMMIT;
