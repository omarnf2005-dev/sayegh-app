-- 0029_items_updated: an index on items.updated_at (engineering review 2027-01-01, L15). The platform console's store health
-- (lib/domain/health.ts, dhahab_health_items) counts each store's items changed in the last 30 days; without this index that
-- read scanned the whole items table of every store (490 ms on 5.5 million rows). With it only the recent rows are read.
-- Backward compatible: an index, nothing else, and db.js has the same one. A plain CREATE INDEX briefly blocks writes to items
-- while it builds; at the pilot the table is small. Applied by the migrate job before the server that ships it starts (§11).
CREATE INDEX ix_items_updated ON items(updated_at);
