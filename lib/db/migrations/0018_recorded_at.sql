-- 0018_recorded_at: when the server recorded each sale and scrap invoice and each sale return (INV.8, docs/migration-plan.md «12. INV»;
-- the owner's answer to q4, 2026-12-30: the register is ordered by sale time with a «وقت التسجيل» column). A device working offline
-- stamps the sale with its own time and the server numbers it on sync, so a register by sale time can show numbers out of order: this
-- column says when each one reached the server. Server time (UTC), never the device's. Backward compatible: NULL for every row before it,
-- shown as unknown. The documents stay immutable (inv_no_update, ret_no_update): the column is written once, at INSERT. db.js has the
-- same columns (EXTRA). Applied by the manual migration job (decision 35), never from these sessions to Supabase.
ALTER TABLE invoices ADD COLUMN recorded_at BIGINT;
ALTER TABLE sale_returns ADD COLUMN recorded_at BIGINT;
