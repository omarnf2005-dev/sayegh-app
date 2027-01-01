-- 0027_store_logo: the store's optional logo (L.1). The owner's ask of 2027-01-01 («ان يحمل logo شعار لمحله ليظهر على لوحة تحكمه وعلى
-- الفواتير ... ويكون تحميل وظهور الشعار اختياري»), with the coordinator's technical calls (docs/migration-plan.md «18», plans/logo-plan):
--   store_logos: one row per store with the image bytes, kept off stores because store rows are read on many hot paths. A store table
--   under the store policy. Never deleted: removing the logo sets bytes to NULL, size to 0 and ver to ''. The image is at most 100 KB,
--   png, jpeg or webp; the server checks the bytes, the type and the dimensions before it writes (lib/domain/logo.ts).
--   stores.logo_ver mirrors store_logos.ver (the first 16 hex of the SHA-256 of the bytes; named ver, not hash, as the export's secret-name rule asks) ('' without a logo), so /invoice-info and the client know when to fetch the image again
--   without reading it. stores.logo_docs (1: on the invoice, the scrap sheet and the return document), logo_header (1: on the dashboard)
--   and logo_grey (0: printed in colour; 1: in grey, for thermal printers) are the owner's toggles, changed through invoice_info.set.
-- Backward compatible: a new table and columns with defaults. db.js has the same (SCHEMA and EXTRA). The version follows 0026 (coupons,
-- PR #468), which merges first. Applied by the manual migration job (decision 35), never from these sessions to Supabase.
ALTER TABLE stores
  ADD COLUMN logo_ver TEXT COLLATE "C" NOT NULL DEFAULT '',
  ADD COLUMN logo_docs INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN logo_header INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN logo_grey INTEGER NOT NULL DEFAULT 0;

CREATE TABLE store_logos(
  store_id TEXT COLLATE "C" PRIMARY KEY REFERENCES stores(id),
  mime TEXT COLLATE "C" NOT NULL DEFAULT '' CHECK(mime IN ('', 'image/png', 'image/jpeg', 'image/webp')),
  bytes BYTEA,
  ver TEXT COLLATE "C" NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL,
  CHECK((bytes IS NULL AND mime = '' AND ver = '' AND size = 0)
     OR (bytes IS NOT NULL AND mime <> '' AND ver ~ '^[0-9a-f]{16}$' AND size = octet_length(bytes) AND size BETWEEN 1 AND 102400)));

CREATE TRIGGER slogo_no_delete BEFORE DELETE ON store_logos FOR EACH ROW EXECUTE FUNCTION forbid_change('store logos are replaced, never deleted');

ALTER TABLE store_logos ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON store_logos TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY migrator_all ON store_logos TO dhahab_migrator USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON store_logos TO dhahab_app;

-- anon and authenticated exist on Supabase only (0002 takes their default privileges away; this keeps the new table the same).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON store_logos FROM %I', r);
    END IF;
  END LOOP;
END
$$;
