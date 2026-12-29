-- 0013_invoice_fields: three fields of the sale invoice (INV.3, docs/migration-plan.md «12. INV»; the owner's answers 7 and 16,
-- 2026-12-29). Backward compatible: columns on invoices, with a default for print_mode, and NULL for the card fields of every invoice
-- before it. db.js has the same columns (EXTRA). Applied by the manual migration job (decision 35), never from these sessions to Supabase.
--
-- print_mode: how the printed invoice shows each piece, chosen before the sale is completed and kept with it, so it prints the same way
-- every time ('detailed': gold, making and stamping apart; 'combined': one amount per piece). card_bank: the bank or the card machine,
-- and card_last4: the last 4 digits of the card (exactly four, never more: no card number is stored, rule 7), for a card payment only.
-- card_no stays the machine's transaction number that pos_verify matches. The invoice stays immutable (inv_no_update).
ALTER TABLE invoices
  ADD COLUMN print_mode TEXT COLLATE "C" NOT NULL DEFAULT 'detailed',
  ADD COLUMN card_bank TEXT COLLATE "C",
  ADD COLUMN card_last4 TEXT COLLATE "C";
