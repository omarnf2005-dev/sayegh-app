-- 0006_daily_snapshots: the daily snapshot of each store for the platform owner (P5-S1.1, docs/migration-plan.md «P5-S1: PR plan»;
-- phase-5.md item 1). Backward compatible: one new table and five functions, nothing else changes. db.js has the same table and
-- triggers. Applied by the manual migration job (decision 35), never from these sessions to Supabase.
--
-- store_daily_snapshots: one row per store and UTC day (rev 1), written once by the daily job; a correction is a new row of the same
-- store and day with the next rev and a reason, and the latest rev is what the day says. Append-only (forbid_change of 0001). The
-- price and the period of the subscription are kept as they were, so that a later rule for the monthly revenue can be recomputed
-- without touching history.
CREATE TABLE store_daily_snapshots(
  store_id TEXT COLLATE "C" NOT NULL REFERENCES stores(id), day TEXT COLLATE "C" NOT NULL CHECK(length(day) = 10), rev INTEGER NOT NULL CHECK(rev >= 1),
  status TEXT COLLATE "C" NOT NULL CHECK(status IN ('none','trial','active','cancelled_pending','grace','readonly','expired','suspended')),
  plan_id TEXT COLLATE "C", plan_code TEXT COLLATE "C", kind TEXT COLLATE "C", period TEXT COLLATE "C",
  price_iqd BIGINT CHECK(price_iqd >= 0), mrr_iqd BIGINT NOT NULL DEFAULT 0 CHECK(mrr_iqd >= 0),
  branches INTEGER NOT NULL DEFAULT 0, users INTEGER NOT NULL DEFAULT 0, last_activity BIGINT, open_orders INTEGER NOT NULL DEFAULT 0,
  taken_at BIGINT NOT NULL, taken_by TEXT COLLATE "C" NOT NULL, reason TEXT COLLATE "C" NOT NULL DEFAULT '' CHECK((rev = 1) = (reason = '')),
  PRIMARY KEY(store_id, day, rev));
-- the day across all stores (the job and the platform owner's reads); one store's history is served by the primary key (PERF-1)
CREATE INDEX ix_snap_day ON store_daily_snapshots(day);
CREATE TRIGGER snap_no_update BEFORE UPDATE ON store_daily_snapshots FOR EACH ROW EXECUTE FUNCTION forbid_change('snapshots are append-only');
CREATE TRIGGER snap_no_delete BEFORE DELETE ON store_daily_snapshots FOR EACH ROW EXECUTE FUNCTION forbid_change('snapshots are append-only');

-- Platform data with a store_id, like platform_audit, but under RLS (SEC-2): no policy and no privilege for dhahab_app, so no store
-- request reads or writes it. Every access goes through the functions below, owned by dhahab_definer.
ALTER TABLE store_daily_snapshots ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY definer_read ON store_daily_snapshots FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_snapshot ON store_daily_snapshots FOR INSERT TO dhahab_definer WITH CHECK (true);
CREATE POLICY migrator_all ON store_daily_snapshots TO dhahab_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON store_daily_snapshots FROM dhahab_app;
GRANT SELECT, INSERT ON store_daily_snapshots TO dhahab_definer;

-- what the job reads besides the platform owner's aggregates of 0004: the price of the subscription and the open payment orders
CREATE FUNCTION dhahab_snap_extra() RETURNS TABLE(store_id text, price_snapshot text, open_orders bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT s.id, sub.price_snapshot, (SELECT COUNT(*) FROM payment_orders o WHERE o.store_id = s.id AND o.status IN ('pending', 'submitted'))
  FROM stores s LEFT JOIN subscriptions sub ON sub.store_id = s.id ORDER BY s.id
$$;

-- one row, or none when the store already has this day and rev (the job runs more than once a day, and from more than one instance)
CREATE FUNCTION dhahab_snap_insert(p_store text, p_day text, p_rev integer, p_status text, p_plan_id text, p_plan_code text, p_kind text, p_period text,
    p_price bigint, p_mrr bigint, p_branches integer, p_users integer, p_last bigint, p_open integer, p_at bigint, p_by text, p_reason text)
  RETURNS TABLE(n bigint)
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH ins AS (
    INSERT INTO store_daily_snapshots(store_id, day, rev, status, plan_id, plan_code, kind, period, price_iqd, mrr_iqd, branches, users, last_activity, open_orders, taken_at, taken_by, reason)
    VALUES (p_store, p_day, p_rev, p_status, p_plan_id, p_plan_code, p_kind, p_period, p_price, p_mrr, p_branches, p_users, p_last, p_open, p_at, p_by, p_reason)
    ON CONFLICT DO NOTHING RETURNING 1)
  SELECT COUNT(*) FROM ins
$$;

-- the stores that have a snapshot of the day
CREATE FUNCTION dhahab_snap_taken(p_day text) RETURNS TABLE(store_id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT DISTINCT x.store_id FROM store_daily_snapshots x WHERE x.day = p_day ORDER BY x.store_id
$$;

-- the day as it stands: the latest rev of each store
CREATE FUNCTION dhahab_snap_day(p_day text) RETURNS SETOF store_daily_snapshots
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT x.* FROM store_daily_snapshots x WHERE x.day = p_day
    AND x.rev = (SELECT MAX(y.rev) FROM store_daily_snapshots y WHERE y.store_id = x.store_id AND y.day = x.day) ORDER BY x.store_id
$$;

-- every rev of one store and day, oldest first (the base of a correction)
CREATE FUNCTION dhahab_snap_revs(p_store text, p_day text) RETURNS SETOF store_daily_snapshots
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT x.* FROM store_daily_snapshots x WHERE x.store_id = p_store AND x.day = p_day ORDER BY x.rev
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['dhahab_snap_extra()', 'dhahab_snap_taken(text)', 'dhahab_snap_day(text)', 'dhahab_snap_revs(text,text)',
      'dhahab_snap_insert(text,text,integer,text,text,text,text,text,bigint,bigint,integer,integer,bigint,integer,bigint,text,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO dhahab_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO dhahab_app', f);
  END LOOP;
END
$$;

-- anon and authenticated exist on Supabase only (0002 takes their default privileges away; this keeps the new table the same).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON store_daily_snapshots FROM %I', r);
    END IF;
  END LOOP;
END
$$;
