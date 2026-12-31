-- 0023_message_ckb: an optional Kurdish (Sorani) title and text for a platform message, L.12.18 (docs/migration-plan.md «17. L»;
-- the owner's answer 4, 2026-12-31). Backward compatible: two nullable columns, no default and no backfill, so every existing row
-- reads NULL ("no Kurdish") and shows in Arabic as before. db.js adds the same columns. Both or neither is the server's rule
-- (lib/domain/messages.ts validate), for both databases alike, since SQLite's ADD COLUMN cannot add a table CHECK. The table-level
-- grants of 0007 cover the new columns; the table has no RLS. Applied by the manual migration job (decision 35), never from these
-- sessions to Supabase, and before the server that uses it starts (operations.md §11).
ALTER TABLE platform_messages ADD COLUMN title_ckb TEXT COLLATE "C";
ALTER TABLE platform_messages ADD COLUMN body_ckb TEXT COLLATE "C";
