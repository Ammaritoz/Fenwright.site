-- Rollback for 003_files.sql. Deletes the downloads; the pipeline still has
-- everything they were made from, and a later sync sends them again.
DROP TABLE IF EXISTS portal_files;
