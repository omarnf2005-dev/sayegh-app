-- 0005_labels: barcode labels, optional for each store and off by default (M3.4c.0, docs/migration-plan.md «M3.4c: PR plan»;
-- the owner's explicit approval 2026-12-24). Backward compatible: five columns with defaults on stores, and one new store table.
-- db.js has the same columns (EXTRA) and table. Applied by the manual migration job (decision 35), never from these sessions to Supabase.
--
-- stores: labels_on (0 = off, 1 = on), label_size (one of the sizes in web/src/labels/sizes.ts), label_code ('auto', 'code128' or
-- 'qr'), label_dpi (203 or 300), label_dx (horizontal offset in tenths of a millimetre, -30 to 30). Changed by the owner alone through
-- the operation labels.set (lib/domain/ops.ts), and read by GET /labels; not part of the store in /state (its shape is fixed).
ALTER TABLE stores
  ADD COLUMN labels_on INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN label_size TEXT COLLATE "C" NOT NULL DEFAULT '40x25',
  ADD COLUMN label_code TEXT COLLATE "C" NOT NULL DEFAULT 'auto',
  ADD COLUMN label_dpi INTEGER NOT NULL DEFAULT 203,
  ADD COLUMN label_dx INTEGER NOT NULL DEFAULT 0;

-- item_labels: the pieces a label was printed for (the last time, by whom, how many times), so that every device of the store knows.
-- Written by label.printed. The primary key leads with store_id, and serves the store policy (PERF-1).
CREATE TABLE item_labels(
  store_id TEXT COLLATE "C" NOT NULL REFERENCES stores(id), item_id TEXT COLLATE "C" NOT NULL,
  t BIGINT NOT NULL, by TEXT COLLATE "C" NOT NULL, n INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(store_id, item_id));
ALTER TABLE item_labels ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON item_labels TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON item_labels TO dhahab_migrator USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON item_labels TO dhahab_app;

-- anon and authenticated exist on Supabase only (0002 takes their default privileges away; this keeps the new table the same).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON item_labels FROM %I', r);
    END IF;
  END LOOP;
END
$$;
