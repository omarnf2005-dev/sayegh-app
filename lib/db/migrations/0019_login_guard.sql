-- 0019_login_guard: failed sign-in counters in the database (FX.5b, docs/migration-plan.md «14. FX ثم P8a», part of SEC-3), per IP
-- and per IP + account pair, with a lock that doubles at each repeat. The per-account counter stays in memory for now (FX.5c waits
-- for the owner, because test12.js of the 412 reads it). A key is text: 'ip:<address>' or 'pair:<address>|<account>', for store users
-- (the account is the store reference and the user name) and for platform admins ('admin:<name>'). No store data, no store_id: the
-- check runs before any store is known, so the table has no RLS policy, only the grants below. Rows untouched for 24 hours are
-- deleted by the background job (the address is personal data). db.js has the same table. Applied by the manual migration job
-- (decision 35), never from these sessions to Supabase.
CREATE TABLE login_guard(
  k TEXT COLLATE "C" PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  locks INTEGER NOT NULL DEFAULT 0,
  lock_until BIGINT NOT NULL DEFAULT 0,
  t BIGINT NOT NULL
);
-- the cleanup by age (EXPLAIN in test-pg/login-protection.test.js)
CREATE INDEX ix_login_guard_t ON login_guard(t);

GRANT SELECT, INSERT, UPDATE, DELETE ON login_guard TO dhahab_app;

-- anon and authenticated exist on Supabase only (0002 takes their default privileges away; this keeps the new table the same).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON login_guard FROM %I', r);
    END IF;
  END LOOP;
END
$$;
