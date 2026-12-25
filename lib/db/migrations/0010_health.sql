-- 0010_health: the store health score of P5-S2.3 (docs/migration-plan.md «P5-S2: PR plan»; phase-5.md item 3). Backward compatible:
-- one nullable column and three read functions. db.js adds the same column (addCols).
--
-- users.last_login_at: the time of the user's last successful sign-in (password, Google or a new Google store), written under the
-- store's lock by users.ts; NULL until the next sign-in, so the existing rows keep their data. The coordinator's technical choice
-- under the owner's general grant (#325): «آخر دخول» beside «آخر نشاط».
ALTER TABLE users ADD COLUMN last_login_at BIGINT;

-- what dhahab_definer reads for the score besides 0003/0004: the items and the sync conflicts, counted per store
GRANT SELECT ON items, conflicts TO dhahab_definer;
CREATE POLICY definer_read ON items FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON conflicts FOR SELECT TO dhahab_definer USING (true);

-- the last sign-in of each store (its most recent user)
CREATE FUNCTION dhahab_health_logins() RETURNS TABLE(k text, c bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.store_id, MAX(u.last_login_at) FROM users u WHERE u.last_login_at IS NOT NULL GROUP BY u.store_id ORDER BY u.store_id
$$;

-- the items added or changed since p_since, per store
CREATE FUNCTION dhahab_health_items(p_since bigint) RETURNS TABLE(k text, c bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT i.store_id, COUNT(*) FROM items i WHERE i.updated_at >= p_since GROUP BY i.store_id ORDER BY i.store_id
$$;

-- the open sync conflicts, per store
CREATE FUNCTION dhahab_health_conflicts() RETURNS TABLE(k text, c bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT x.store_id, COUNT(*) FROM conflicts x WHERE x.status = 'open' GROUP BY x.store_id ORDER BY x.store_id
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['dhahab_health_logins()', 'dhahab_health_items(bigint)', 'dhahab_health_conflicts()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO dhahab_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO dhahab_app', f);
  END LOOP;
END
$$;
