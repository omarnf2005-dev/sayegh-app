-- 0004_definer_platform: the SECURITY DEFINER functions of the remaining cross-store paths (M1.2b batch 4, PR 4.8b; decision (س4)
-- in docs/migration-plan.md «الدفعة 4: PR plan», المدير الفني بتفويض المالك 2026-12-22): the platform admin's aggregates and lists
-- (admin.js), the payment lookups by id and the expiry sweep (payments.js), the subscriptions sweep and the start-up partner assignment
-- (billing.js). Same rules as 0003: one function per path (CROSS_FUNCTIONS in lib/db/cross-store.ts), the columns of the SQLite
-- statement the code keeps, SECURITY DEFINER, search_path pinned, owner dhahab_definer, EXECUTE for dhahab_app alone. With these the
-- closed list of statements without a store context is empty.
--
-- Also here:
--   * dhahab_session_user (0003) is dropped (review of 4.8a): it served only resolveSession's st-less contract of test12, which the
--     server path no longer reaches; on PostgreSQL that call now refuses (AUTH) with no function behind it.
--   * dhahab_bootstrap_partners is the one function that writes (the coordinator's condition on bootstrap, review of 4.6): a start-up
--     step only, inserting the partner subscription and its event for the stores without a subscription, exactly as the SQLite
--     statements do (test-pg/context-billing-admin.test.js compares it with ensureSubscription). It runs on the migrations
--     connection: EXECUTE for dhahab_migrator only, and only for stores created before this migration ran (review of 4.8b).
--   * least privilege (condition 2 of the review of 4.7): the application keeps no DELETE on the platform tables and no UPDATE or
--     DELETE on platform_audit or on the append-only store tables (their triggers forbid both anyway).

CREATE FUNCTION dhahab_admin_branch_counts() RETURNS TABLE(k text, c bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT b.store_id, COUNT(*) FROM branches b WHERE b.active = 1 GROUP BY b.store_id
$$;

CREATE FUNCTION dhahab_admin_user_counts() RETURNS TABLE(k text, c bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.store_id, COUNT(*) FROM users u WHERE u.active = 1 GROUP BY u.store_id
$$;

CREATE FUNCTION dhahab_admin_invoice_counts(p_since bigint) RETURNS TABLE(k text, c bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT i.store_id, COUNT(*) FROM invoices i WHERE i.t >= p_since GROUP BY i.store_id
$$;

CREATE FUNCTION dhahab_admin_last_activity() RETURNS TABLE(k text, c bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT a.store_id, MAX(a.t) FROM audit a GROUP BY a.store_id
$$;

CREATE FUNCTION dhahab_admin_store_meta() RETURNS SETOF store_meta
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT m.* FROM store_meta m
$$;

CREATE FUNCTION dhahab_admin_subscribers() RETURNS TABLE(store_id text, name text, created_at bigint, plan_id text, kind text, period text, trial_ends_at bigint, period_end bigint,
    grace_ends_at bigint, suspended integer, suspended_at bigint, cancel_at_period_end integer, pending_plan_id text, plan_code text, plan_name text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT s.id, s.name, s.created_at, sub.plan_id, sub.kind, sub.period, sub.trial_ends_at, sub.period_end, sub.grace_ends_at, sub.suspended,
         sub.suspended_at, sub.cancel_at_period_end, sub.pending_plan_id, p.code, p.name
  FROM stores s LEFT JOIN subscriptions sub ON sub.store_id = s.id LEFT JOIN plans p ON p.id = sub.plan_id ORDER BY s.created_at, s.id
$$;

CREATE FUNCTION dhahab_admin_plan_subscribers(p_plan text) RETURNS TABLE(c bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT COUNT(*) FROM subscriptions x WHERE x.plan_id = p_plan
$$;

CREATE FUNCTION dhahab_admin_submitted_orders() RETURNS TABLE(c bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT COUNT(*) FROM payment_orders o WHERE o.status = 'submitted'
$$;

CREATE FUNCTION dhahab_admin_new_refunds() RETURNS TABLE(c bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT COUNT(*) FROM refund_requests r WHERE r.status = 'new'
$$;

CREATE FUNCTION dhahab_admin_payments(p_status text) RETURNS TABLE(id text, store_id text, kind text, plan_id text, period text, amount_iqd bigint, price_snapshot text, status text, provider text, provider_ref text, idempotency_key text, created_by text, created_at bigint, expires_at bigint, submitted_at bigint, decided_at bigint, decided_by text, decision_reason text, receipt_no text, store_name text, plan_code text, method text, reference_no text, paid_at bigint, amount_claimed bigint, flags text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT o.id, o.store_id, o.kind, o.plan_id, o.period, o.amount_iqd, o.price_snapshot, o.status, o.provider, o.provider_ref, o.idempotency_key, o.created_by, o.created_at, o.expires_at, o.submitted_at, o.decided_at, o.decided_by, o.decision_reason, o.receipt_no, s.name, p.code, sb.method, sb.reference_no, sb.paid_at, sb.amount_claimed, sb.flags
  FROM payment_orders o JOIN stores s ON s.id = o.store_id LEFT JOIN plans p ON p.id = o.plan_id LEFT JOIN payment_submissions sb ON sb.order_id = o.id
  WHERE p_status IS NULL OR o.status = p_status ORDER BY (o.status = 'submitted') DESC, o.created_at DESC
$$;

CREATE FUNCTION dhahab_admin_payment_counts() RETURNS TABLE(status text, c bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT o.status, COUNT(*) FROM payment_orders o GROUP BY o.status
$$;

CREATE FUNCTION dhahab_admin_payment(p_id text) RETURNS TABLE(id text, store_id text, kind text, plan_id text, period text, amount_iqd bigint, price_snapshot text, status text, provider text, provider_ref text, idempotency_key text, created_by text, created_at bigint, expires_at bigint, submitted_at bigint, decided_at bigint, decided_by text, decision_reason text, receipt_no text, store_name text, plan_code text, method text, reference_no text, paid_at bigint, amount_claimed bigint, flags text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT o.id, o.store_id, o.kind, o.plan_id, o.period, o.amount_iqd, o.price_snapshot, o.status, o.provider, o.provider_ref, o.idempotency_key, o.created_by, o.created_at, o.expires_at, o.submitted_at, o.decided_at, o.decided_by, o.decision_reason, o.receipt_no, s.name, p.code, sb.method, sb.reference_no, sb.paid_at, sb.amount_claimed, sb.flags
  FROM payment_orders o JOIN stores s ON s.id = o.store_id LEFT JOIN plans p ON p.id = o.plan_id LEFT JOIN payment_submissions sb ON sb.order_id = o.id
  WHERE o.id = p_id
$$;

CREATE FUNCTION dhahab_admin_refunds(p_status text) RETURNS TABLE(id text, store_id text, order_id text, reason text, status text, created_at bigint, refund_amount bigint, store_name text,
    order_amount bigint, receipt_no text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT r.id, r.store_id, r.order_id, r.reason, r.status, r.created_at, r.refund_amount, s.name, o.amount_iqd, o.receipt_no
  FROM refund_requests r JOIN stores s ON s.id = r.store_id JOIN payment_orders o ON o.id = r.order_id
  WHERE p_status IS NULL OR r.status = p_status ORDER BY (r.status = 'new') DESC, r.created_at DESC
$$;

CREATE FUNCTION dhahab_subscriptions_all() RETURNS SETOF subscriptions
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT x.* FROM subscriptions x
$$;

CREATE FUNCTION dhahab_order(p_id text) RETURNS SETOF payment_orders
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT o.* FROM payment_orders o WHERE o.id = p_id
$$;

CREATE FUNCTION dhahab_expired_order_stores(p_now bigint) RETURNS TABLE(store_id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT DISTINCT o.store_id FROM payment_orders o WHERE o.status = 'pending' AND o.expires_at <= p_now ORDER BY o.store_id
$$;

CREATE FUNCTION dhahab_order_store(p_id text) RETURNS TABLE(store_id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT o.store_id FROM payment_orders o WHERE o.id = p_id
$$;

CREATE FUNCTION dhahab_refund_store(p_id text) RETURNS TABLE(store_id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT r.store_id FROM refund_requests r WHERE r.id = p_id
$$;

CREATE FUNCTION dhahab_proof_hash_seen(p_hash text) RETURNS TABLE(seen integer)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT 1 FROM payment_submissions sb WHERE sb.proof_hash = p_hash LIMIT 1
$$;

CREATE FUNCTION dhahab_receipt(p_no text) RETURNS SETOF receipts
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT x.* FROM receipts x WHERE x.no = p_no
$$;

CREATE FUNCTION dhahab_refund_view(p_id text) RETURNS TABLE(id text, store_id text, order_id text, reason text, details text, status text, decided_by text, decision_reason text, refund_amount bigint, refund_method text, refund_ref text, refunded_at bigint, subscription_action text, flags text, created_by text, created_at bigint, updated_at bigint, order_amount bigint, receipt_no text, store_name text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT r.id, r.store_id, r.order_id, r.reason, r.details, r.status, r.decided_by, r.decision_reason, r.refund_amount, r.refund_method, r.refund_ref,
         r.refunded_at, r.subscription_action, r.flags, r.created_by, r.created_at, r.updated_at, o.amount_iqd, o.receipt_no, s.name
  FROM refund_requests r JOIN payment_orders o ON o.id = r.order_id JOIN stores s ON s.id = r.store_id WHERE r.id = p_id
$$;

-- the start-up partner assignment (review of 4.8b, المدير الفني بتفويض المالك 2026-12-22): EXECUTE for dhahab_migrator only, never
-- for the application (the step runs on the migrations connection), and a second defence inside: only stores created before the moment
-- this migration ran, the moment the subscription system starts on this database, written into the body as a constant. A store
-- created later always has its trial from createStore, so it can never be given a free partner plan by this function.
DO $do$
BEGIN
  EXECUTE format($f$CREATE FUNCTION dhahab_bootstrap_partners(p_now bigint) RETURNS TABLE(store_id text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $b$
#variable_conflict use_column
DECLARE v_plan text; v_id text; v_cutoff CONSTANT bigint := %s;
BEGIN
  FOR v_id IN SELECT s.id FROM stores s WHERE s.created_at < v_cutoff AND s.id NOT IN (SELECT x.store_id FROM subscriptions x) ORDER BY s.id LOOP
    IF v_plan IS NULL THEN
      SELECT p.id INTO v_plan FROM plans p WHERE p.code = 'partner';
      IF v_plan IS NULL THEN RAISE EXCEPTION 'باقة الشريك غير موجودة' USING ERRCODE = 'P0001'; END IF;
    END IF;
    INSERT INTO subscriptions(store_id, kind, plan_id, started_at, updated_at, last_status) VALUES (v_id, 'partner', v_plan, p_now, p_now, 'active')
      ON CONFLICT (store_id) DO NOTHING;
    IF FOUND THEN
      INSERT INTO subscription_events(store_id, type, actor, reason, t) VALUES (v_id, 'partner.assigned', 'system', 'متجر قائم قبل نظام الاشتراكات', p_now);
      store_id := v_id;
      RETURN NEXT;
    END IF;
  END LOOP;
END
$b$$f$, (extract(epoch FROM clock_timestamp()) * 1000)::bigint);
END
$do$;

-- owner and EXECUTE
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['dhahab_admin_branch_counts()',
      'dhahab_admin_user_counts()',
      'dhahab_admin_invoice_counts(bigint)',
      'dhahab_admin_last_activity()',
      'dhahab_admin_store_meta()',
      'dhahab_admin_subscribers()',
      'dhahab_admin_plan_subscribers(text)',
      'dhahab_admin_submitted_orders()',
      'dhahab_admin_new_refunds()',
      'dhahab_admin_payments(text)',
      'dhahab_admin_payment_counts()',
      'dhahab_admin_payment(text)',
      'dhahab_admin_refunds(text)',
      'dhahab_subscriptions_all()',
      'dhahab_order(text)',
      'dhahab_expired_order_stores(bigint)',
      'dhahab_order_store(text)',
      'dhahab_refund_store(text)',
      'dhahab_proof_hash_seen(text)',
      'dhahab_receipt(text)',
      'dhahab_refund_view(text)',
      'dhahab_bootstrap_partners(bigint)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO dhahab_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF f <> 'dhahab_bootstrap_partners(bigint)' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO dhahab_app', f); END IF;
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION dhahab_bootstrap_partners(bigint) TO dhahab_migrator; -- the migrations connection alone, never dhahab_app

-- what dhahab_definer may read (0003 gave it stores, users, api_keys, customers, workshops) and the two inserts of the bootstrap step
GRANT SELECT ON branches, invoices, audit, store_meta, subscriptions, plans, payment_orders, payment_submissions, refund_requests, receipts TO dhahab_definer;
GRANT INSERT ON subscriptions, subscription_events TO dhahab_definer;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO dhahab_definer;
CREATE POLICY definer_read ON branches FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON invoices FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON audit FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON store_meta FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON subscriptions FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON payment_orders FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON payment_submissions FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON refund_requests FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_read ON receipts FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY definer_bootstrap ON subscriptions FOR INSERT TO dhahab_definer WITH CHECK (true);
CREATE POLICY definer_bootstrap ON subscription_events FOR INSERT TO dhahab_definer WITH CHECK (true);

-- the st-less session read (0003) has no production caller left
DROP FUNCTION dhahab_session_user(text);

-- least privilege for the application (review of 4.7, condition 2)
REVOKE DELETE ON plans, plan_prices, platform_settings, platform_admins, legal_documents, payment_methods, receipt_counters, platform_audit FROM dhahab_app;
REVOKE UPDATE ON platform_audit FROM dhahab_app;
REVOKE UPDATE, DELETE ON audit, invoices, invoice_lines, receipts, subscription_events FROM dhahab_app;
