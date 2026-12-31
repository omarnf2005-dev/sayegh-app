-- 0021_schema_state: what the server checks at start-up on PostgreSQL, PG.1 (docs/migration-plan.md «16. PG»). Backward compatible:
-- one read function and one grant, no table change. The server connects as dhahab_app, which has nothing on schema_migrations
-- (0002_roles_rls.sql, and test-pg/roles-rls.test.js); it reads the applied versions and checksums through this function, owned by
-- dhahab_definer, and refuses to start when a migration in lib/db/migrations/ is not applied or a checksum differs (lib/db/open.ts).
-- The table itself stays out of the application's reach. Applied by the manual migration job (decision 35), never from these
-- sessions to Supabase. No SQLite counterpart: db.js has no schema_migrations (its schema is built at start-up).
GRANT SELECT ON schema_migrations TO dhahab_definer;

CREATE FUNCTION dhahab_schema_state() RETURNS TABLE(version integer, name text, checksum text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT m.version, m.name, m.checksum FROM schema_migrations m ORDER BY m.version
$$;
ALTER FUNCTION dhahab_schema_state() OWNER TO dhahab_definer;
REVOKE ALL ON FUNCTION dhahab_schema_state() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dhahab_schema_state() TO dhahab_app;
