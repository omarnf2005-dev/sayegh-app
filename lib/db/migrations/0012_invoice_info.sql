-- 0012_invoice_info: «معلومات الفاتورة» for each store (INV.1, docs/migration-plan.md «12. INV»; the owner's answers 1 to 4, 8, 22 and 25,
-- 2026-12-29). Backward compatible: columns with defaults on stores, nothing else. db.js has the same columns (EXTRA). Applied by the
-- manual migration job (decision 35), never from these sessions to Supabase.
--
-- Each text is optional and printed only when written and shown: inv_address, inv_phone, inv_license (the licence number), inv_tax_no,
-- inv_policy (one line on returns and exchanges), inv_stamp (the store's stamp, a data: URL of a small picture, or ''). inv_show is a
-- JSON object of booleans for those six keys (address, phone, license, tax_no, policy, stamp); a missing key is not shown. inv_kurdistan
-- (0 or 1): the store is in the Kurdistan Region; kept now, used by the bilingual invoice (INV.9). Changed by the owner alone through
-- the operation invoice_info.set (lib/domain/ops.ts), and read by GET /invoice-info; not part of the store in /state (its shape is fixed).
ALTER TABLE stores
  ADD COLUMN inv_address TEXT COLLATE "C" NOT NULL DEFAULT '',
  ADD COLUMN inv_phone TEXT COLLATE "C" NOT NULL DEFAULT '',
  ADD COLUMN inv_license TEXT COLLATE "C" NOT NULL DEFAULT '',
  ADD COLUMN inv_tax_no TEXT COLLATE "C" NOT NULL DEFAULT '',
  ADD COLUMN inv_policy TEXT COLLATE "C" NOT NULL DEFAULT '',
  ADD COLUMN inv_stamp TEXT COLLATE "C" NOT NULL DEFAULT '',
  ADD COLUMN inv_show TEXT COLLATE "C" NOT NULL DEFAULT '{}',
  ADD COLUMN inv_kurdistan INTEGER NOT NULL DEFAULT 0;
