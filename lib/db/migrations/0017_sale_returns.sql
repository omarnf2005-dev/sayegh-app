-- 0017_sale_returns: the sale return (INV.4, docs/migration-plan.md «12. INV»; the owner's answer to q2 of 2026-12-30: the shop pays back
-- the returned pieces' amounts as sold, in cash now, and some pieces of an invoice may come back without the others, each piece whole).
-- Backward compatible: two new append-only store tables; no row changes. The sale invoice and its lines are never touched: a return is
-- a new document with its own number (R-, from doc_counters). db.js does the same. Applied by the manual migration job (decision 35),
-- never from these sessions to Supabase.
CREATE TABLE sale_returns(
  id TEXT COLLATE "C" NOT NULL, store_id TEXT COLLATE "C" NOT NULL REFERENCES stores(id), no TEXT COLLATE "C" NOT NULL,
  invoice_id TEXT COLLATE "C" NOT NULL, t BIGINT NOT NULL, by TEXT COLLATE "C" NOT NULL, total BIGINT NOT NULL,
  branch_id TEXT COLLATE "C" NOT NULL DEFAULT 'main', device TEXT COLLATE "C",
  PRIMARY KEY(store_id, id), UNIQUE(store_id, no), FOREIGN KEY(store_id, invoice_id) REFERENCES invoices(store_id, id));
-- the returns of an invoice (the invoice list, the return screen): EXPLAIN in test-pg/sale-return.test.js
CREATE INDEX ix_sale_returns_invoice ON sale_returns(store_id, invoice_id);
-- one line per returned piece, with its amount from the sale line. The second unique key keeps a piece of an invoice to one return.
CREATE TABLE sale_return_lines(
  return_id TEXT COLLATE "C" NOT NULL, line_no INTEGER NOT NULL, store_id TEXT COLLATE "C" NOT NULL REFERENCES stores(id),
  invoice_id TEXT COLLATE "C" NOT NULL, item_id TEXT COLLATE "C" NOT NULL, total BIGINT NOT NULL,
  PRIMARY KEY(store_id, return_id, line_no), UNIQUE(store_id, invoice_id, item_id),
  FOREIGN KEY(store_id, return_id) REFERENCES sale_returns(store_id, id));
CREATE TRIGGER ret_no_update BEFORE UPDATE ON sale_returns FOR EACH ROW EXECUTE FUNCTION forbid_change('sale returns are immutable');
CREATE TRIGGER ret_no_delete BEFORE DELETE ON sale_returns FOR EACH ROW EXECUTE FUNCTION forbid_change('sale returns are immutable');
CREATE TRIGGER retl_no_update BEFORE UPDATE ON sale_return_lines FOR EACH ROW EXECUTE FUNCTION forbid_change('sale return lines are immutable');
CREATE TRIGGER retl_no_delete BEFORE DELETE ON sale_return_lines FOR EACH ROW EXECUTE FUNCTION forbid_change('sale return lines are immutable');

ALTER TABLE sale_returns ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON sale_returns TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON sale_returns TO dhahab_migrator USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON sale_returns TO dhahab_app;
ALTER TABLE sale_return_lines ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON sale_return_lines TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON sale_return_lines TO dhahab_migrator USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON sale_return_lines TO dhahab_app;

-- anon and authenticated exist on Supabase only (0002 takes their default privileges away; this keeps the new tables the same).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON sale_returns, sale_return_lines FROM %I', r);
    END IF;
  END LOOP;
END
$$;
