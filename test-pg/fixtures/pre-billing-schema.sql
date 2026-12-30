-- P8a.6 (docs/migration-plan.md «14. FX ثم P8a»): مخطط ما قبل الاشتراكات لاختبار test-pg/old-schema-migration.test.js.
-- مأخوذ مرة واحدة من SCHEMA في db.js بأول commit (6f7c5f1): الجداول قبل جداول الفوترة والمنصة (plans وما بعده)، ومشغّلا
-- append-only للتدقيق والفواتير. لا يُعدَّل: هو قاعدة قديمة يفتحها db.js الحالي فيرحّلها.
CREATE TABLE IF NOT EXISTS stores(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0,
  stamp_fee INTEGER NOT NULL DEFAULT 2000, aml_usd INTEGER NOT NULL DEFAULT 4000,
  usd_rate INTEGER NOT NULL DEFAULT 1310, created_at INTEGER NOT NULL, scrap_pct INTEGER NOT NULL DEFAULT 93, mithqal_g REAL NOT NULL DEFAULT 5, currency TEXT NOT NULL DEFAULT 'د.ع', dial_code TEXT NOT NULL DEFAULT '964', manager_wa TEXT NOT NULL DEFAULT '', waste_max_pct REAL NOT NULL DEFAULT 3, po_tol_pct REAL NOT NULL DEFAULT 0.5, lead_days INTEGER NOT NULL DEFAULT 7, conc_pct INTEGER NOT NULL DEFAULT 50, pos_verify INTEGER NOT NULL DEFAULT 0, tpl TEXT NOT NULL DEFAULT '', price_source TEXT NOT NULL DEFAULT 'manual', iqw_key TEXT NOT NULL DEFAULT '', iqw_license INTEGER NOT NULL DEFAULT 0, iqw_interval INTEGER NOT NULL DEFAULT 30, iqw_status TEXT NOT NULL DEFAULT '', iqw_pause_until INTEGER NOT NULL DEFAULT 0, iqw_override_h INTEGER NOT NULL DEFAULT 6);
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN('owner','seller','accountant')),
  salt TEXT NOT NULL, hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, branch_id TEXT NOT NULL DEFAULT 'main', totp_secret TEXT, totp_on INTEGER NOT NULL DEFAULT 0, email TEXT, google_sub TEXT, has_pw INTEGER NOT NULL DEFAULT 1,
  UNIQUE(store_id,name));
CREATE TABLE IF NOT EXISTS items(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL, w REAL NOT NULL CHECK(w>0), k INTEGER NOT NULL CHECK(k IN(9,14,18,21,22,24)),
  origin TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'جديد'
    CHECK(status IN('جديد','كسر','أمانة','محجوزة','عند الورشة','مباع','مُسلَّمة')),
  stamped INTEGER NOT NULL DEFAULT 0, stamp_no TEXT, barcode TEXT, note TEXT DEFAULT '',
  ver INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL, cost TEXT, added_at INTEGER, branch_id TEXT NOT NULL DEFAULT 'main', pub INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS ix_items_store ON items(store_id,status);
CREATE TABLE IF NOT EXISTS wages(
  store_id TEXT NOT NULL, origin TEXT NOT NULL, k INTEGER NOT NULL, fee INTEGER NOT NULL CHECK(fee>=0),
  PRIMARY KEY(store_id,origin,k));
CREATE TABLE IF NOT EXISTS price_history(
  id INTEGER PRIMARY KEY AUTOINCREMENT, store_id TEXT NOT NULL, t INTEGER NOT NULL,
  k INTEGER NOT NULL, price INTEGER NOT NULL CHECK(price>0), by TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual');
CREATE INDEX IF NOT EXISTS ix_price ON price_history(store_id,k,t);
CREATE TABLE IF NOT EXISTS invoices(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, no TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN('sale','scrap')),
  t INTEGER NOT NULL, by TEXT NOT NULL, lines TEXT NOT NULL, total INTEGER NOT NULL,
  pay TEXT NOT NULL, card_no TEXT, received INTEGER NOT NULL CHECK(received=1),
  customer TEXT, ex_ref TEXT, device TEXT, cust_id TEXT, branch_id TEXT NOT NULL DEFAULT 'main', UNIQUE(store_id,no));
CREATE INDEX IF NOT EXISTS ix_inv ON invoices(store_id,t);
CREATE TABLE IF NOT EXISTS audit(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, store_id TEXT NOT NULL, t INTEGER NOT NULL,
  type TEXT NOT NULL, user TEXT NOT NULL, det TEXT NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_audit ON audit(store_id,seq);
CREATE TABLE IF NOT EXISTS origins(
  store_id TEXT NOT NULL, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(store_id,name));
CREATE TABLE IF NOT EXISTS amanat(
  item_id TEXT PRIMARY KEY, store_id TEXT NOT NULL, customer TEXT NOT NULL, phone TEXT, reason TEXT NOT NULL,
  due TEXT NOT NULL, signature TEXT, t INTEGER NOT NULL, returned_at INTEGER, returned_by TEXT, cust_id TEXT);
CREATE INDEX IF NOT EXISTS ix_amanat ON amanat(store_id,returned_at);
CREATE TABLE IF NOT EXISTS reviews(
  store_id TEXT NOT NULL, seq INTEGER NOT NULL, by TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY(store_id,seq));
CREATE TABLE IF NOT EXISTS ops(
  store_id TEXT NOT NULL, op_id TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(store_id,op_id));
CREATE TABLE IF NOT EXISTS conflicts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, store_id TEXT NOT NULL, op_id TEXT NOT NULL, reason TEXT NOT NULL,
  op TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', t INTEGER NOT NULL, resolved_by TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS changes(
  cursor INTEGER PRIMARY KEY AUTOINCREMENT, store_id TEXT NOT NULL, entity TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_changes ON changes(store_id,cursor);

CREATE TABLE IF NOT EXISTS customers(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
  id_no TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', token TEXT NOT NULL, id_image TEXT,
  created_at INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS ix_cust ON customers(store_id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_cust_token ON customers(token);
CREATE TABLE IF NOT EXISTS wa_queue(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, t INTEGER NOT NULL, cust_id TEXT, phone TEXT NOT NULL, text TEXT NOT NULL,
  kind TEXT NOT NULL, ref TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','opened','sent','dismissed')),
  by TEXT NOT NULL, updated_t INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_wa ON wa_queue(store_id,status);
CREATE TABLE IF NOT EXISTS workshops(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', token TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ws_token ON workshops(token);
CREATE TABLE IF NOT EXISTS work_orders(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, no TEXT NOT NULL, workshop_id TEXT NOT NULL, t_sent INTEGER NOT NULL,
  due TEXT NOT NULL, w_in REAL NOT NULL, k INTEGER NOT NULL, descr TEXT NOT NULL DEFAULT '', w_expected REAL NOT NULL,
  item_ids TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'open' CHECK(status IN('open','in_production','ready','received')),
  gp_in INTEGER NOT NULL, received_t INTEGER, w_out REAL, loss_g REAL, loss_pct REAL, fee INTEGER, total_cost INTEGER,
  late_days INTEGER, note TEXT NOT NULL DEFAULT '', by TEXT NOT NULL, branch_id TEXT NOT NULL DEFAULT 'main', UNIQUE(store_id,no));
CREATE TABLE IF NOT EXISTS suppliers(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS purchase_orders(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, no TEXT NOT NULL, supplier_id TEXT NOT NULL, currency TEXT NOT NULL,
  fx_rate REAL NOT NULL, lines TEXT NOT NULL, shipping INTEGER NOT NULL DEFAULT 0, fees INTEGER NOT NULL DEFAULT 0, due TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN('open','partial','received')), created_t INTEGER NOT NULL,
  received_t INTEGER, by TEXT NOT NULL, UNIQUE(store_id,no));
CREATE TABLE IF NOT EXISTS po_receipts(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, po_id TEXT NOT NULL, t INTEGER NOT NULL, by TEXT NOT NULL, w_total REAL NOT NULL,
  value_iqd INTEGER NOT NULL, extra_iqd INTEGER NOT NULL, unstamped INTEGER NOT NULL DEFAULT 0, pieces INTEGER NOT NULL,
  closing INTEGER NOT NULL DEFAULT 0, detail TEXT NOT NULL DEFAULT '{}', note TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS supplier_payments(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, supplier_id TEXT NOT NULL, t INTEGER NOT NULL,
  amount INTEGER NOT NULL CHECK(amount>0), note TEXT NOT NULL DEFAULT '', by TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS branches(
  id TEXT NOT NULL, store_id TEXT NOT NULL, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(store_id,id));
CREATE TABLE IF NOT EXISTS api_keys(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
  sandbox INTEGER NOT NULL DEFAULT 0, scopes TEXT NOT NULL DEFAULT 'read', created_at INTEGER NOT NULL, last_used INTEGER,
  active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS pos_tx(
  store_id TEXT NOT NULL, tx_id TEXT NOT NULL, amount INTEGER NOT NULL, t INTEGER NOT NULL, used_by TEXT, PRIMARY KEY(store_id,tx_id));
CREATE TABLE IF NOT EXISTS goaml(
  store_id TEXT NOT NULL, invoice_no TEXT NOT NULL, status TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '', t INTEGER NOT NULL,
  by TEXT NOT NULL, PRIMARY KEY(store_id,invoice_no));
CREATE TABLE IF NOT EXISTS rec_feedback(
  store_id TEXT NOT NULL, cat TEXT NOT NULL, accepted INTEGER NOT NULL, t INTEGER NOT NULL);
-- ===== الاشتراكات والباقات =====

CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS inv_no_update BEFORE UPDATE ON invoices BEGIN SELECT RAISE(ABORT,'invoices are immutable'); END;
CREATE TRIGGER IF NOT EXISTS inv_no_delete BEFORE DELETE ON invoices BEGIN SELECT RAISE(ABORT,'invoices are immutable'); END;
