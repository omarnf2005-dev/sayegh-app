-- 0011_wa_partners: WhatsApp messages to suppliers and workshops, P4-S.4 (docs/migration-plan.md «P4: PR plan»; decision d3, the
-- owner's explicit approval 2026-12-25: a purchase order to the supplier, a work order to the workshop, and a reminder of a late
-- delivery for both, sent from the shop owner's own WhatsApp by a prefilled wa.me link, with no paid provider). Backward compatible:
-- two nullable columns on wa_queue beside cust_id, each with its composite foreign key and an index that starts with store_id, as
-- the baseline's ix_wa_cust. db.js adds the same columns (addCols) and indexes.
ALTER TABLE wa_queue ADD COLUMN supplier_id TEXT COLLATE "C";
ALTER TABLE wa_queue ADD COLUMN workshop_id TEXT COLLATE "C";
ALTER TABLE wa_queue ADD CONSTRAINT wa_queue_supplier_fk FOREIGN KEY (store_id, supplier_id) REFERENCES suppliers (store_id, id);
ALTER TABLE wa_queue ADD CONSTRAINT wa_queue_workshop_fk FOREIGN KEY (store_id, workshop_id) REFERENCES workshops (store_id, id);
CREATE INDEX ix_wa_supplier ON wa_queue (store_id, supplier_id);
CREATE INDEX ix_wa_workshop ON wa_queue (store_id, workshop_id);
