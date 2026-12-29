-- 0014_branch_manager: the branch manager role and the history of login names (BM.2, docs/migration-plan.md «13. BM»; the owner's
-- decisions of 2026-12-29). Backward compatible: a wider CHECK on users.role and one new append-only store table; no row changes.
-- db.js does the same (on SQLite the CHECK changes by rebuilding users once). Applied by the manual migration job (decision 35), never
-- from these sessions to Supabase.
--
-- users.role: 'manager' («مدير فرع») besides the three roles. What a manager may do is the server's (BM.3); this only lets the row exist.
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('owner','seller','accountant','manager'));

-- user_names: each login name a user had before a rename (BM.5 writes it, with the rename and its audit line, in one locked
-- transaction). The primary key keeps a former name to its one user in the store, so no other user takes it: the old records keep
-- the name as text (invoices.by, audit.user), and they must still read as that user's. The seller's own invoices read their current
-- name and these. Append-only, under the store policy.
CREATE TABLE user_names(
  store_id TEXT COLLATE "C" NOT NULL REFERENCES stores(id), name TEXT COLLATE "C" NOT NULL, user_id TEXT COLLATE "C" NOT NULL,
  t BIGINT NOT NULL, PRIMARY KEY(store_id, name));
-- a user's former names (the seller's own invoices, the rename check): EXPLAIN in test-pg/branch-manager-schema.test.js
CREATE INDEX ix_user_names_user ON user_names(store_id, user_id);
CREATE TRIGGER uname_no_update BEFORE UPDATE ON user_names FOR EACH ROW EXECUTE FUNCTION forbid_change('user names are append-only');
CREATE TRIGGER uname_no_delete BEFORE DELETE ON user_names FOR EACH ROW EXECUTE FUNCTION forbid_change('user names are append-only');

ALTER TABLE user_names ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON user_names TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON user_names TO dhahab_migrator USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON user_names TO dhahab_app;

-- anon and authenticated exist on Supabase only (0002 takes their default privileges away; this keeps the new table the same).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON user_names FROM %I', r);
    END IF;
  END LOOP;
END
$$;
