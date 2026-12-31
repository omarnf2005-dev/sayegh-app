-- 0025_inv_qr: whether the store prints the verification QR (L.13.3) on its receipts. The owner's ask of 2026-12-31 («ايقاف صاحب
-- المحل لظهور qr على الوصولات او تفعيلها ... من الاعدادات»), with the coordinator's technical calls: one column per store, on (1) by
-- default for existing and new stores. Off only hides the printed QR and its caption on the sale invoice, the scrap sheet and the
-- return document: every document still gets its verify_token, and /r/<code> keeps working, so turning it back on prints the QR on old
-- receipts too. Changed by the owner alone through invoice_info.set (lib/domain/ops.ts), read by GET /invoice-info; not in /state.
-- Backward compatible: a column with a default, nothing else; db.js has the same column (EXTRA). Applied by the manual migration job
-- (decision 35), never from these sessions to Supabase, and before the server that uses it starts (§11).
ALTER TABLE stores ADD COLUMN inv_qr INTEGER NOT NULL DEFAULT 1;
