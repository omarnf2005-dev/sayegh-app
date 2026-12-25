-- 0008_lifecycle: what the lifecycle messages of P4-S.3 read across the stores (docs/migration-plan.md «P4: PR plan»; phase-4.md
-- item 4). Backward compatible: two read functions, nothing else changes. The subscriptions come from dhahab_subscriptions_all (0004);
-- these two give the payment orders and the refund requests decided since a time, so that the tick job (never a request handler)
-- writes one message per decision. Same rules as 0004: SECURITY DEFINER, STABLE, search_path pinned, owner dhahab_definer, EXECUTE
-- for dhahab_app alone; dhahab_definer already reads both tables (definer_read of 0004).
CREATE FUNCTION dhahab_life_orders(p_since bigint) RETURNS TABLE(id text, store_id text, status text, decision_reason text, decided_at bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT o.id, o.store_id, o.status, o.decision_reason, o.decided_at FROM payment_orders o
  WHERE o.status IN ('approved', 'rejected') AND o.decided_at >= p_since ORDER BY o.decided_at NULLS FIRST, o.id
$$;

CREATE FUNCTION dhahab_life_refunds(p_since bigint) RETURNS TABLE(id text, store_id text, status text, decision_reason text, updated_at bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT r.id, r.store_id, r.status, r.decision_reason, r.updated_at FROM refund_requests r
  WHERE r.status IN ('approved', 'rejected') AND r.updated_at >= p_since ORDER BY r.updated_at, r.id
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['dhahab_life_orders(bigint)', 'dhahab_life_refunds(bigint)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO dhahab_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO dhahab_app', f);
  END LOOP;
END
$$;
