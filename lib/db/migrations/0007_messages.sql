-- 0007_messages: the platform's messages to the stores inside the app (P4-S.1, docs/migration-plan.md «P4: PR plan»; phase-4.md
-- item 1). Backward compatible: three new tables and one function, nothing else changes. db.js has the same tables and triggers.
-- Applied by the manual migration job (decision 35), never from these sessions to Supabase.
--
-- platform_messages: written by the platform owner (and by the lifecycle job of P4-S.3, source 'lifecycle', one row per
-- lifecycle_key = store + event + period). Platform data without a store_id, like plans: no RLS, and the application has no DELETE
-- (a message is cancelled, not removed). The body is plain text; the server refuses markup (P4-S.2) and the screen shows it as text.
-- target is JSON: {"all":true}, or {"plans":[codes]}, {"states":[statuses]} or {"stores":[ids]}.
CREATE TABLE platform_messages(
  id TEXT COLLATE "C" PRIMARY KEY, title TEXT COLLATE "C" NOT NULL, body TEXT COLLATE "C" NOT NULL,
  kind TEXT COLLATE "C" NOT NULL CHECK(kind IN ('info','warning','promo','maintenance','critical')),
  target TEXT COLLATE "C" NOT NULL DEFAULT '{"all":true}', starts_at BIGINT NOT NULL, ends_at BIGINT, dismissible INTEGER NOT NULL DEFAULT 1,
  status TEXT COLLATE "C" NOT NULL CHECK(status IN ('draft','scheduled','active','expired','cancelled')),
  source TEXT COLLATE "C" NOT NULL DEFAULT 'admin' CHECK(source IN ('admin','lifecycle')), lifecycle_key TEXT COLLATE "C" UNIQUE,
  created_by TEXT COLLATE "C", created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
  CHECK(ends_at IS NULL OR ends_at > starts_at), CHECK((source = 'lifecycle') = (lifecycle_key IS NOT NULL)));
-- the messages a store may see now: by status and start (the store's reads and the console's list)
CREATE INDEX ix_pmsg_status ON platform_messages(status, starts_at);

-- message_deliveries: the first time a store received a message (in the app). message_reads: a user saw it in the list ('read') or
-- closed it ('dismissed'), once each. Both append-only store tables under the store policy; the counts per message for the console
-- go through dhahab_msg_stats (below).
CREATE TABLE message_deliveries(
  store_id TEXT COLLATE "C" NOT NULL REFERENCES stores(id), message_id TEXT COLLATE "C" NOT NULL REFERENCES platform_messages(id),
  channel TEXT COLLATE "C" NOT NULL DEFAULT 'in_app' CHECK(channel IN ('in_app')), delivered_at BIGINT NOT NULL,
  PRIMARY KEY(store_id, message_id, channel));
CREATE INDEX ix_msg_deliv_msg ON message_deliveries(message_id);
CREATE TABLE message_reads(
  store_id TEXT COLLATE "C" NOT NULL REFERENCES stores(id), message_id TEXT COLLATE "C" NOT NULL REFERENCES platform_messages(id),
  user_id TEXT COLLATE "C" NOT NULL, action TEXT COLLATE "C" NOT NULL CHECK(action IN ('read','dismissed')), t BIGINT NOT NULL,
  PRIMARY KEY(store_id, message_id, user_id, action));
CREATE INDEX ix_msg_reads_msg ON message_reads(message_id);
CREATE TRIGGER mdel_no_update BEFORE UPDATE ON message_deliveries FOR EACH ROW EXECUTE FUNCTION forbid_change('message deliveries are append-only');
CREATE TRIGGER mdel_no_delete BEFORE DELETE ON message_deliveries FOR EACH ROW EXECUTE FUNCTION forbid_change('message deliveries are append-only');
CREATE TRIGGER mread_no_update BEFORE UPDATE ON message_reads FOR EACH ROW EXECUTE FUNCTION forbid_change('message reads are append-only');
CREATE TRIGGER mread_no_delete BEFORE DELETE ON message_reads FOR EACH ROW EXECUTE FUNCTION forbid_change('message reads are append-only');

ALTER TABLE message_deliveries ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON message_deliveries TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY definer_read ON message_deliveries FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY migrator_all ON message_deliveries TO dhahab_migrator USING (true) WITH CHECK (true);
ALTER TABLE message_reads ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY app_store ON message_reads TO dhahab_app USING (store_id = current_setting('app.store_id', true)) WITH CHECK (store_id = current_setting('app.store_id', true));
CREATE POLICY definer_read ON message_reads FOR SELECT TO dhahab_definer USING (true);
CREATE POLICY migrator_all ON message_reads TO dhahab_migrator USING (true) WITH CHECK (true);

-- least privilege, as 0004 for the platform tables and the append-only store tables
GRANT SELECT, INSERT, UPDATE ON platform_messages TO dhahab_app;
GRANT SELECT, INSERT ON message_deliveries, message_reads TO dhahab_app;
GRANT SELECT ON message_deliveries, message_reads TO dhahab_definer;

-- the console's counts per message, across the stores: delivered, read, dismissed (distinct stores for deliveries, distinct users
-- for reads and dismissals)
CREATE FUNCTION dhahab_msg_stats() RETURNS TABLE(message_id text, delivered bigint, readers bigint, dismissed bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT m.id,
    (SELECT COUNT(*) FROM message_deliveries d WHERE d.message_id = m.id),
    (SELECT COUNT(*) FROM message_reads r WHERE r.message_id = m.id AND r.action = 'read'),
    (SELECT COUNT(*) FROM message_reads r WHERE r.message_id = m.id AND r.action = 'dismissed')
  FROM platform_messages m ORDER BY m.id
$$;
GRANT SELECT ON platform_messages TO dhahab_definer;
ALTER FUNCTION dhahab_msg_stats() OWNER TO dhahab_definer;
REVOKE ALL ON FUNCTION dhahab_msg_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION dhahab_msg_stats() TO dhahab_app;

-- anon and authenticated exist on Supabase only (0002 takes their default privileges away; this keeps the new tables the same).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON platform_messages, message_deliveries, message_reads FROM %I', r);
    END IF;
  END LOOP;
END
$$;
