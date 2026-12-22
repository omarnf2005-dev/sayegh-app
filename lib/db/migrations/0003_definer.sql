-- 0003_definer: the narrow SECURITY DEFINER functions of the cross-store paths, first part (M1.2b batch 4, PR 4.8a; decision (س4)
-- in docs/migration-plan.md «الدفعة 4: PR plan», المدير الفني بتفويض المالك 2026-12-22). Backward compatible: functions, grants and
-- read policies only.
--
-- Under RLS (0002) the application role sees only the store set in app.store_id. A path that must find its store first (sign-in,
-- an API key, a portal token, a session without st) or that walks the stores (background jobs) calls one function here, one per
-- path (lib/db/cross-store.ts, CROSS_FUNCTIONS): it returns only that path's rows and columns, the same as the SQLite statement the
-- code keeps on SQLite (test-pg/definer.test.js compares both).
--   * owner dhahab_definer (NOLOGIN, not connected to), SECURITY DEFINER, STABLE, SET search_path = pg_catalog, public;
--   * EXECUTE taken from PUBLIC and given to dhahab_app alone;
--   * dhahab_definer may SELECT only the tables these functions read, through a FOR SELECT policy of its own; it writes nothing.
-- The code never calls them inside a store context (cross() throws there), so a store request cannot read another store with them.
-- Precondition on Supabase: the role applying migrations may set the owner to dhahab_definer (it is a member, or the operator does it).

CREATE FUNCTION dhahab_store_name_taken(p_name text) RETURNS TABLE(taken integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT 1 FROM stores s WHERE lower(s.name) = lower(p_name) LIMIT 1
$$;

CREATE FUNCTION dhahab_login_stores(p_ref text) RETURNS TABLE(id text, name text, created_at bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT s.id, s.name, s.created_at FROM stores s WHERE s.id = p_ref OR lower(s.name) = lower(p_ref) ORDER BY s.created_at, s.id
$$;

CREATE FUNCTION dhahab_google_users(p_sub text) RETURNS TABLE(id text, store_id text, name text, role text, salt text, hash text,
    active integer, branch_id text, totp_secret text, totp_on integer, email text, google_sub text, has_pw integer, sname text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.id, u.store_id, u.name, u.role, u.salt, u.hash, u.active, u.branch_id, u.totp_secret, u.totp_on, u.email, u.google_sub,
         u.has_pw, s.name
  FROM users u JOIN stores s ON s.id = u.store_id WHERE u.google_sub = p_sub AND u.active = 1 ORDER BY u.id
$$;

CREATE FUNCTION dhahab_session_user(p_id text) RETURNS TABLE(id text, store_id text, name text, role text, branch_id text,
    totp_on integer, email text, google_sub text, has_pw integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.id, u.store_id, u.name, u.role, u.branch_id, u.totp_on, u.email, u.google_sub, u.has_pw FROM users u
  WHERE u.id = p_id AND u.active = 1
$$;

CREATE FUNCTION dhahab_stores_all() RETURNS TABLE(id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT s.id FROM stores s ORDER BY s.created_at, s.id
$$;

CREATE FUNCTION dhahab_stores_iqwealth() RETURNS TABLE(id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT s.id FROM stores s WHERE s.price_source = 'iqwealth' ORDER BY s.created_at, s.id
$$;

CREATE FUNCTION dhahab_api_key(p_hash text) RETURNS SETOF api_keys
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT k.* FROM api_keys k WHERE k.key_hash = p_hash AND k.active = 1
$$;

CREATE FUNCTION dhahab_customer_by_token(p_token text) RETURNS SETOF customers
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT c.* FROM customers c WHERE c.token = p_token AND c.active = 1
$$;

CREATE FUNCTION dhahab_workshop_by_token(p_token text) RETURNS SETOF workshops
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT w.* FROM workshops w WHERE w.token = p_token AND w.active = 1
$$;

-- owner, EXECUTE, and what the owner may read
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['dhahab_store_name_taken(text)', 'dhahab_login_stores(text)', 'dhahab_google_users(text)',
      'dhahab_session_user(text)', 'dhahab_stores_all()', 'dhahab_stores_iqwealth()', 'dhahab_api_key(text)',
      'dhahab_customer_by_token(text)', 'dhahab_workshop_by_token(text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO dhahab_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO dhahab_app', f);
  END LOOP;
END
$$;

GRANT USAGE ON SCHEMA public TO dhahab_definer;
GRANT SELECT ON stores, users, api_keys, customers, workshops TO dhahab_definer;
CREATE POLICY definer_read ON stores FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON users FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON api_keys FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON customers FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON workshops FOR SELECT TO dhahab_definer USING (true);
