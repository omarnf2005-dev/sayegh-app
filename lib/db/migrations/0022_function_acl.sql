-- 0022_function_acl: who may execute the functions of public, set again by their owners, for a migrations user that is not a
-- superuser (Supabase's postgres, docs/operations.md §11). Backward compatible: privileges only, no table or function change.
-- 0003, 0004, 0006–0010 and 0021 hand each SECURITY DEFINER function to dhahab_definer (ALTER FUNCTION … OWNER TO) and only then
-- REVOKE ALL … FROM PUBLIC and GRANT EXECUTE … TO dhahab_app. A superuser may still do both; any other user is no longer the owner
-- by then, so PostgreSQL only warned and PUBLIC kept the EXECUTE every new function gets, dhahab_app got nothing. Here the owner
-- itself issues them (SET LOCAL ROLE dhahab_definer: the migrations user holds SET on it, §11). On a superuser's database the
-- definer functions end as they were; the runner's own functions (the triggers') lose PUBLIC's EXECUTE, which firing never checks.
-- test-pg/function-acl.test.js applies every migration as a non-superuser and compares each ACL with a superuser's run. New
-- migrations REVOKE and GRANT before ALTER … OWNER TO (CLAUDE.md). Applied by the manual migration job, never from these sessions.

-- the runner's functions (the triggers')
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proowner <> 'dhahab_definer'::regrole LOOP
    EXECUTE format('REVOKE ALL ON ROUTINE %s FROM PUBLIC', f);
  END LOOP;
END
$$;

-- dhahab_definer's: dhahab_app executes each, but dhahab_bootstrap_partners, which the migrations connection alone runs (0004)
SET LOCAL ROLE dhahab_definer;
DO $$
DECLARE f regprocedure; r text;
DECLARE supa boolean := EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('anon', 'authenticated'));
BEGIN
  FOR f IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proowner = 'dhahab_definer'::regrole LOOP
    EXECUTE format('REVOKE ALL ON ROUTINE %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO %I', f,
      CASE WHEN f = 'dhahab_bootstrap_partners(bigint)'::regprocedure THEN 'dhahab_migrator' ELSE 'dhahab_app' END);
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON ROUTINE %s FROM %I', f, r); END IF;
    END LOOP;
  END LOOP;
  -- Supabase (anon and authenticated exist there only): nothing for them, nor for PUBLIC, in what dhahab_definer may own later
  IF supa THEN
    ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC; -- global: per schema cannot take back PUBLIC's default
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
        EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
      END IF;
    END LOOP;
  END IF;
END
$$;
RESET ROLE;

-- Supabase: the grants it makes by itself (default privileges of the migrations user in public, for anon, authenticated and
-- service_role) taken back from anon and authenticated once more, on everything in public now and on what the migrations user
-- creates later. 0002 did the same before the later migrations; this covers anything granted since. No-op on plain PostgreSQL.
DO $$
DECLARE r text; f regprocedure;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      FOR f IN SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proowner <> 'dhahab_definer'::regrole LOOP
        EXECUTE format('REVOKE ALL ON ROUTINE %s FROM %I', f, r); -- the runner's own; dhahab_definer's above
      END LOOP;
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END
$$;
