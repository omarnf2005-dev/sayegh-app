-- 0024_verify_token: the receipt verification code, L.13.3 (docs/migration-plan.md «17. L»; the coordinator's ask and plan of
-- 2026-12-31). Each new sale invoice, scrap sheet and sale return gets 128 random bits as 32 hex characters, made on the device
-- (so a receipt printed offline carries its QR) or by the server when the app sends none, written once at INSERT. A QR on the paper
-- opens the public read-only page /r/<code> (lib/api/public.ts). Backward compatible: two nullable columns, no default and no
-- backfill. invoices and sale_returns are immutable by trigger (legal retention), and old paper has no QR anyway, so every existing
-- row reads NULL and has no page. One partial unique index each. The format is the server's rule (lib/domain/ops.ts), for both
-- databases alike, since SQLite's ADD COLUMN cannot add a CHECK. The page finds the document across stores through one narrow
-- SECURITY DEFINER function, like the portals (0003): it returns the kind, store and id only, and the page reads the rest in the
-- store's context under RLS. Grants are given before the owner changes (0022). db.js adds the same columns and indexes. Applied by the
-- manual migration job (decision 35), never from these sessions to Supabase, and before the server that uses it starts (§11).
ALTER TABLE invoices ADD COLUMN verify_token TEXT COLLATE "C";
ALTER TABLE sale_returns ADD COLUMN verify_token TEXT COLLATE "C";
CREATE UNIQUE INDEX ux_inv_verify ON invoices(verify_token) WHERE verify_token IS NOT NULL;
CREATE UNIQUE INDEX ux_ret_verify ON sale_returns(verify_token) WHERE verify_token IS NOT NULL;

CREATE FUNCTION dhahab_receipt_by_token(p_token text) RETURNS TABLE(kind text, store_id text, id text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT 'invoice'::text, i.store_id::text, i.id::text FROM invoices i WHERE i.verify_token = p_token
  UNION ALL
  SELECT 'return'::text, r.store_id::text, r.id::text FROM sale_returns r WHERE r.verify_token = p_token
$$;
REVOKE ALL ON FUNCTION dhahab_receipt_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dhahab_receipt_by_token(text) TO dhahab_app;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON FUNCTION dhahab_receipt_by_token(text) FROM %I', r); END IF;
  END LOOP;
END
$$;
ALTER FUNCTION dhahab_receipt_by_token(text) OWNER TO dhahab_definer;

-- dhahab_definer reads invoices already (0004); of sale_returns only the three columns the function needs, through a policy of its own
GRANT SELECT (store_id, id, verify_token) ON sale_returns TO dhahab_definer;
CREATE POLICY definer_read ON sale_returns FOR SELECT TO dhahab_definer USING (true);
