-- 0002_roles_rls: roles, grants and row-level security (M1.2b batch 4, PR 4.7; decisions (س2) and (س3) in docs/migration-plan.md
-- «الدفعة 4: PR plan», المدير الفني بتفويض المالك 2026-12-22). Backward compatible: no table, column or data changes; the only new
-- objects besides roles, grants and policies are five non-unique indexes for the policies (PERF-1) and the two append-only triggers
-- on invoice_lines (approved for 4.7), which db.js adds to SQLite too. Applied by the manual migration job (decision 35), never from these sessions to Supabase.
--
-- Roles (cluster-wide, created here only if missing, NOLOGIN: logins and passwords are set by the operator, never in the repository):
--   dhahab_migrator  applies migrations; in production the migration job connects as it and it owns the tables (in tests the
--                    superuser that ran the migrations owns them). FORCE ROW LEVEL SECURITY covers the owner, so it has its own
--                    policy that lets it see and change every row (data migrations).
--   dhahab_app       the role the application uses: no ownership, NOBYPASSRLS, only SELECT/INSERT/UPDATE/DELETE on the tables
--                    and USAGE on their sequences; every store table is limited to the store set in app.store_id by the adapter
--                    (set_config('app.store_id', …, true), PR 4.3). No context means no rows (fail closed).
--   dhahab_definer   will own the narrow SECURITY DEFINER functions of PR 4.8; nothing is granted to it yet.
-- Supabase exposes the public schema through PostgREST to anon and authenticated: every privilege on our tables, sequences and
-- functions is taken from them, now and by default for objects the migration role creates later.
--
-- The store tables are the 35 of STORE_TABLES in lib/db/store-context.ts (every table with store_id except platform_audit, whose
-- store_id is a reference, plus stores and payment_submissions); test-pg/roles-rls.test.js checks the two lists are the same.
-- The seven platform tables (plans, plan_prices, platform_settings, platform_admins, legal_documents, payment_methods,
-- receipt_counters) and platform_audit have no store policy. schema_migrations is not granted to the application.

-- ===== roles =====
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['dhahab_migrator', 'dhahab_app', 'dhahab_definer'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      BEGIN
        EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT', r);
      EXCEPTION WHEN duplicate_object OR unique_violation THEN
        NULL; -- created at the same moment by another database's migration (roles are cluster-wide)
      END;
    END IF;
  END LOOP;
END
$$;

-- ===== grants =====
GRANT USAGE ON SCHEMA public TO dhahab_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO dhahab_app;
REVOKE ALL ON schema_migrations FROM dhahab_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO dhahab_app;

-- anon and authenticated exist on Supabase only.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END
$$;

-- ===== row-level security =====
-- One policy for the application per table: the row's store is the store set in the transaction. current_setting(…, true) is
-- NULL or '' without a context, which matches no row and lets no row in.
ALTER TABLE amanat ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON amanat TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON amanat TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON api_keys TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON api_keys TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE audit ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON audit TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON audit TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE branches ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON branches TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON branches TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE changes ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON changes TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON changes TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE conflicts ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON conflicts TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON conflicts TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE customers ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON customers TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON customers TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE goaml ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON goaml TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON goaml TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE invoice_lines ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON invoice_lines TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON invoice_lines TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON invoices TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON invoices TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE items ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON items TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON items TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE legal_acceptances ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON legal_acceptances TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON legal_acceptances TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE ops ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON ops TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON ops TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE origins ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON origins TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON origins TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE payment_orders ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON payment_orders TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON payment_orders TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE po_receipts ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON po_receipts TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON po_receipts TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE pos_tx ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON pos_tx TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON pos_tx TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE price_history ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON price_history TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON price_history TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON purchase_orders TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON purchase_orders TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE rec_feedback ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON rec_feedback TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON rec_feedback TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE receipts ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON receipts TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON receipts TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE refund_requests ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON refund_requests TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON refund_requests TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE reviews ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON reviews TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON reviews TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE store_meta ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON store_meta TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON store_meta TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE subscription_events ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON subscription_events TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON subscription_events TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON subscriptions TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON subscriptions TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE supplier_payments ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON supplier_payments TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON supplier_payments TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON suppliers TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON suppliers TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE users ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON users TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON users TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE wa_queue ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON wa_queue TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON wa_queue TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE wages ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON wages TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON wages TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE work_orders ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON work_orders TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON work_orders TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE workshops ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON workshops TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON workshops TO dhahab_migrator USING (true) WITH CHECK (true);
-- stores: the row is the store itself.
ALTER TABLE stores ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON stores TO dhahab_app USING (id = current_setting('app.store_id', true)) WITH CHECK (id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON stores TO dhahab_migrator USING (true) WITH CHECK (true);
-- payment_submissions has no store_id: it follows its order (order_id is UNIQUE, payment_orders.id the primary key). The subquery
-- on payment_orders is itself under payment_orders' policy.
ALTER TABLE payment_submissions ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON payment_submissions TO dhahab_app
  USING (EXISTS (SELECT 1 FROM payment_orders o WHERE o.id = payment_submissions.order_id AND o.store_id = current_setting('app.store_id', true)))
  WITH CHECK (EXISTS (SELECT 1 FROM payment_orders o WHERE o.id = payment_submissions.order_id AND o.store_id = current_setting('app.store_id', true)));
CREATE POLICY migrator_all ON payment_submissions TO dhahab_migrator USING (true) WITH CHECK (true);

-- ===== indexes for the policies (PERF-1) =====
-- Every store table is reached through an index whose leading column is store_id (id for stores; payment_submissions through its
-- UNIQUE order_id, its order through an index of payment_orders), shown by EXPLAIN in test-pg/roles-rls.test.js. These five had none; db.js adds
-- the same non-unique indexes to SQLite.
CREATE INDEX ix_apikeys_store ON api_keys(store_id,created_at);
CREATE INDEX ix_conflicts_store ON conflicts(store_id,status,id);
CREATE INDEX ix_recfb_store ON rec_feedback(store_id,cat);
CREATE INDEX ix_receipts_store ON receipts(store_id,issued_at);
CREATE INDEX ix_refund_store ON refund_requests(store_id,created_at);

-- ===== invoice_lines is append-only like invoices (approved for 4.7; db.js has the same two triggers) =====
CREATE TRIGGER il_no_update BEFORE UPDATE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION forbid_change('invoice lines are immutable');
CREATE TRIGGER il_no_delete BEFORE DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION forbid_change('invoice lines are immutable');
