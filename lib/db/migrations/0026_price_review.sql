-- 0026_price_review: how fetched IQWealth prices reach the store's sale prices. The owner's decision of 2027-01-01 («نعم أضفه», on the
-- engineering review's price-source proposal): a per-store mode, with «review before apply» (1) as the default for existing and new
-- stores, and «automatic with guard» (0), the behaviour before this column (applied at once unless a carat jumps more than 15%).
-- In review mode every fetch that changes a price waits in iqw_status.pending beside the current prices, with its source time; sales
-- keep the current prices until the owner approves (as fetched, or after editing). Changed by the owner alone through /prices/source,
-- read by /state inside iqw_status (review: true or false), approved through /prices/apply-pending; every change and approval is audited.
-- Backward compatible: a column with a default, nothing else; db.js has the same column (EXTRA). Applied by the manual migration job
-- (decision 35), never from these sessions to Supabase, and before the server that uses it starts (§11).
ALTER TABLE stores ADD COLUMN iqw_review INTEGER NOT NULL DEFAULT 1;
