-- 0016_doc_counters: invoice numbering per kind, branch and year (INV.2, docs/migration-plan.md «12. INV»; the owner's answer to q1 of
-- 2026-12-30: S-1-2027-00001, KS-, R-). Backward compatible: one nullable column on branches and one new store table; no row changes,
-- old invoice numbers stay as they are. db.js does the same. Applied by the manual migration job (decision 35), never from these
-- sessions to Supabase.
--
-- branches.no: the branch's number in the invoice number, in the order the branches were made. The main branch is 1 always and keeps
-- this NULL; a new branch takes the next number when branch.set makes it, and a branch made before this migration when it first numbers
-- an invoice (the store lock is held both times). The unique index keeps one number to one branch in the store.
ALTER TABLE branches ADD COLUMN no INTEGER;
CREATE UNIQUE INDEX ux_branches_no ON branches(store_id, no);

-- doc_counters: the last number given for (store, branch, kind, Baghdad year). It rises inside the operation's own locked transaction,
-- so a rejected operation rolls it back and leaves no gap, as stores.seq does today (W and P stay on stores.seq). One row per key, read
-- and written by its primary key only.
CREATE TABLE doc_counters(
  store_id TEXT COLLATE "C" NOT NULL REFERENCES stores(id), branch_id TEXT COLLATE "C" NOT NULL, kind TEXT COLLATE "C" NOT NULL,
  year INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(store_id, branch_id, kind, year));
CREATE TRIGGER dcount_no_delete BEFORE DELETE ON doc_counters FOR EACH ROW EXECUTE FUNCTION forbid_change('document counters are never deleted');

ALTER TABLE doc_counters ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON doc_counters TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON doc_counters TO dhahab_migrator USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON doc_counters TO dhahab_app;

-- anon and authenticated exist on Supabase only (0002 takes their default privileges away; this keeps the new table the same).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON doc_counters FROM %I', r);
    END IF;
  END LOOP;
END
$$;
