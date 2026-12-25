-- 0009_metrics: what the platform metrics of P5-S2.2 read for a period (docs/migration-plan.md «P5-S2: PR plan»; phase-5.md item 2).
-- Backward compatible: three indexes and three read functions, nothing else changes. db.js has the same indexes.
--
-- PERF-4 (section 4.12): the counts and MRR of a day come from store_daily_snapshots (P5-S1); the flows of a period read only the
-- rows of that period, by time across the stores, which the existing indexes (all beginning with store_id) do not serve.
CREATE INDEX ix_sub_events_t ON subscription_events(t);
CREATE INDEX ix_pay_decided ON payment_orders(decided_at);
CREATE INDEX ix_refund_refunded ON refund_requests(refunded_at);

-- dhahab_definer reads the events (it only inserted them, for the bootstrap step of 0004): SELECT and its policy, as for the other
-- platform reads of 0004; dhahab_app keeps its own store's rows alone (app_store of 0002)
GRANT SELECT ON subscription_events TO dhahab_definer;
CREATE POLICY definer_read ON subscription_events FOR SELECT TO dhahab_definer USING (true);

-- the subscription events of [p_from, p_to), oldest first
CREATE FUNCTION dhahab_metric_events(p_from bigint, p_to bigint) RETURNS TABLE(id bigint, store_id text, t bigint, type text, before text, after text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT e.id, e.store_id, e.t, e.type, e.before, e.after FROM subscription_events e WHERE e.t >= p_from AND e.t < p_to ORDER BY e.t, e.id
$$;

-- the payment orders approved in [p_from, p_to)
CREATE FUNCTION dhahab_metric_paid(p_from bigint, p_to bigint) RETURNS TABLE(id text, store_id text, kind text, amount_iqd bigint, decided_at bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT o.id, o.store_id, o.kind, o.amount_iqd, o.decided_at FROM payment_orders o
  WHERE o.status = 'approved' AND o.decided_at >= p_from AND o.decided_at < p_to ORDER BY o.decided_at NULLS FIRST, o.id
$$;

-- the refunds paid out in [p_from, p_to)
CREATE FUNCTION dhahab_metric_refunds(p_from bigint, p_to bigint) RETURNS TABLE(id text, store_id text, refund_amount bigint, refunded_at bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT r.id, r.store_id, r.refund_amount, r.refunded_at FROM refund_requests r
  WHERE r.status = 'approved' AND r.refunded_at >= p_from AND r.refunded_at < p_to ORDER BY r.refunded_at NULLS FIRST, r.id
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['dhahab_metric_events(bigint,bigint)', 'dhahab_metric_paid(bigint,bigint)', 'dhahab_metric_refunds(bigint,bigint)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO dhahab_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO dhahab_app', f);
  END LOOP;
END
$$;
