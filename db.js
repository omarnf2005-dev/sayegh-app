'use strict';
const { DatabaseSync, backup: sqliteBackup } = require('node:sqlite'); // مدمجة في Node 22.13+ — بلا تثبيت ولا ترجمة

// أعمدة أُضيفت بعد الإصدارات الأولى: تُضاف تلقائياً (ALTER TABLE) لأي قاعدة بيانات قديمة عند أول تشغيل
const EXTRA = {
  stores: ['scrap_pct INTEGER NOT NULL DEFAULT 93', 'mithqal_g REAL NOT NULL DEFAULT 5', "currency TEXT NOT NULL DEFAULT 'د.ع'",
    "dial_code TEXT NOT NULL DEFAULT '964'", "manager_wa TEXT NOT NULL DEFAULT ''", 'waste_max_pct REAL NOT NULL DEFAULT 3',
    'po_tol_pct REAL NOT NULL DEFAULT 0.5', 'lead_days INTEGER NOT NULL DEFAULT 7', 'conc_pct INTEGER NOT NULL DEFAULT 50',
    'pos_verify INTEGER NOT NULL DEFAULT 0', "tpl TEXT NOT NULL DEFAULT ''",
    "price_source TEXT NOT NULL DEFAULT 'manual'", "iqw_key TEXT NOT NULL DEFAULT ''", 'iqw_license INTEGER NOT NULL DEFAULT 0', 'iqw_interval INTEGER NOT NULL DEFAULT 30',
    "iqw_status TEXT NOT NULL DEFAULT ''", 'iqw_pause_until INTEGER NOT NULL DEFAULT 0', 'iqw_override_h INTEGER NOT NULL DEFAULT 6',
    'aml_enforce INTEGER NOT NULL DEFAULT 0',
    // M3.4c.0: ملصقات الباركود، اختيارية لكل متجر ومعطّلة افتراضياً (موافقة المالك الصريحة 2026-12-24)، و0005_labels.sql في PostgreSQL
    'labels_on INTEGER NOT NULL DEFAULT 0', "label_size TEXT NOT NULL DEFAULT '40x25'", "label_code TEXT NOT NULL DEFAULT 'auto'",
    'label_dpi INTEGER NOT NULL DEFAULT 203', 'label_dx INTEGER NOT NULL DEFAULT 0',
    // INV.1: «معلومات الفاتورة»، كلها اختيارية بإظهار لكل حقل (أجوبة المالك 2026-12-29)، و0012_invoice_info.sql في PostgreSQL
    "inv_address TEXT NOT NULL DEFAULT ''", "inv_phone TEXT NOT NULL DEFAULT ''", "inv_license TEXT NOT NULL DEFAULT ''", "inv_tax_no TEXT NOT NULL DEFAULT ''",
    "inv_policy TEXT NOT NULL DEFAULT ''", "inv_stamp TEXT NOT NULL DEFAULT ''", "inv_show TEXT NOT NULL DEFAULT '{}'", 'inv_kurdistan INTEGER NOT NULL DEFAULT 0', 'inv_qr INTEGER NOT NULL DEFAULT 1',
    "logo_ver TEXT NOT NULL DEFAULT ''", 'logo_docs INTEGER NOT NULL DEFAULT 1', 'logo_header INTEGER NOT NULL DEFAULT 1', 'logo_grey INTEGER NOT NULL DEFAULT 0', 'iqw_review INTEGER NOT NULL DEFAULT 1'], // L.1 (0027_store_logo.sql)؛ iqw_review (0028_price_review.sql)
  items: ['cost TEXT', 'added_at INTEGER', "branch_id TEXT NOT NULL DEFAULT 'main'", 'pub INTEGER NOT NULL DEFAULT 0'],
  invoices: ['cust_id TEXT', "branch_id TEXT NOT NULL DEFAULT 'main'", 'aml_flag TEXT',
    "print_mode TEXT NOT NULL DEFAULT 'detailed'", 'card_bank TEXT', 'card_last4 TEXT', 'recorded_at INTEGER', 'verify_token TEXT'], // INV.3 (0013_invoice_fields.sql): طريقة العرض والبطاقة؛ INV.8 (0018_recorded_at.sql): وقت تسجيل الخادم
  users: ["branch_id TEXT NOT NULL DEFAULT 'main'", 'totp_secret TEXT', 'totp_on INTEGER NOT NULL DEFAULT 0', 'email TEXT', 'google_sub TEXT', 'has_pw INTEGER NOT NULL DEFAULT 1', 'last_login_at INTEGER',
    'sess_ver INTEGER NOT NULL DEFAULT 0', 'sess_keep TEXT', 'totp_step INTEGER NOT NULL DEFAULT 0'], // last_login_at: P5-S2.3 (0010_health.sql)؛ sess_ver وsess_keep: FX.6 (0020_session_ver.sql); totp_step: L4 (0030_totp_step.sql)
  platform_admins: ['sess_ver INTEGER NOT NULL DEFAULT 0', 'sess_keep TEXT', 'totp_step INTEGER NOT NULL DEFAULT 0'], // totp_step: L4 (0030_totp_step.sql) // FX.6 (0020_session_ver.sql): إصدار جلسة المدير
  amanat: ['cust_id TEXT'],
  sale_returns: ['recorded_at INTEGER', 'verify_token TEXT'], // INV.8 (0018_recorded_at.sql)؛ L.13.3 (0024_verify_token.sql): رمز التحقق
  wa_queue: ['supplier_id TEXT', 'workshop_id TEXT'], // P4-S.4 (0011_wa_partners.sql): رسائل واتساب للموردين والورش
  audit: ['branch_id TEXT'], conflicts: ['branch_id TEXT'], // BM.4 (0015_branch_scope.sql): فرع السجل والتعارض
  branches: ['no INTEGER'], // INV.2 (0016_doc_counters.sql): رقم الفرع في رقم الفاتورة، والرئيسي 1 بلا قيمة
  platform_messages: ['title_ckb TEXT', 'body_ckb TEXT'], // L.12.18 (0023_message_ckb.sql): العنوان والنص بالكردية، اختياريان معاً
  payment_orders: ['list_price_iqd INTEGER', 'discount_iqd INTEGER NOT NULL DEFAULT 0', 'coupon_code TEXT'], // C.1 (0026_coupons.sql): خصم الكوبون على الطلب
};
const cols = (t) => EXTRA[t].map((c) => ', ' + c).join('');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS stores(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0,
  stamp_fee INTEGER NOT NULL DEFAULT 2000, aml_usd INTEGER NOT NULL DEFAULT 4000,
  usd_rate INTEGER NOT NULL DEFAULT 1310, created_at INTEGER NOT NULL${cols('stores')});
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN('owner','seller','accountant','manager')),
  salt TEXT NOT NULL, hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1${cols('users')},
  UNIQUE(store_id,name));
CREATE TABLE IF NOT EXISTS items(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL, w REAL NOT NULL CHECK(w>0), k INTEGER NOT NULL CHECK(k IN(9,14,18,21,22,24)),
  origin TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'جديد'
    CHECK(status IN('جديد','كسر','أمانة','محجوزة','عند الورشة','مباع','مُسلَّمة')),
  stamped INTEGER NOT NULL DEFAULT 0, stamp_no TEXT, barcode TEXT, note TEXT DEFAULT '',
  ver INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL${cols('items')});
CREATE INDEX IF NOT EXISTS ix_items_store ON items(store_id,status);
CREATE INDEX IF NOT EXISTS ix_items_updated ON items(updated_at); -- L15 (0029_items_updated.sql): the console's store health reads recent changes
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
  customer TEXT, ex_ref TEXT, device TEXT${cols('invoices')}, UNIQUE(store_id,no));
CREATE INDEX IF NOT EXISTS ix_inv ON invoices(store_id,t);
-- بنود الفاتورة (القرار 19، الدفعة 4 PR 4.1): صف لكل بند يُكتب في معاملة الفاتورة نفسها إلى جانب invoices.lines، وهو المصدر للقراءة في الدفعة 4.
-- الأعمدة كما في 0001_baseline.sql. المفتاح الأجنبي المركّب (store_id, invoice_id) هناك على PostgreSQL؛ هنا المعرّف id فريد عالمياً في invoices وitems.
CREATE TABLE IF NOT EXISTS invoice_lines(
  invoice_id TEXT NOT NULL REFERENCES invoices(id), line_no INTEGER NOT NULL, store_id TEXT NOT NULL REFERENCES stores(id),
  item_id TEXT REFERENCES items(id), gp INTEGER, gp_t INTEGER, wage_override INTEGER, fee INTEGER, cost INTEGER,
  metal INTEGER NOT NULL, wage INTEGER NOT NULL, stamp INTEGER NOT NULL, total INTEGER NOT NULL, detail TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY(store_id,invoice_id,line_no));
CREATE INDEX IF NOT EXISTS ix_il_item ON invoice_lines(store_id,item_id);
-- الدفعة 4 PR 4.7: بنود الفاتورة لا تُعدَّل ولا تُحذف، كالفاتورة نفسها (التصحيح بمستند جديد)؛ والترحيل 0002 يضيف المشغّلين نفسيهما
CREATE TRIGGER IF NOT EXISTS il_no_update BEFORE UPDATE ON invoice_lines BEGIN SELECT RAISE(ABORT,'invoice lines are immutable'); END;
CREATE TRIGGER IF NOT EXISTS il_no_delete BEFORE DELETE ON invoice_lines BEGIN SELECT RAISE(ABORT,'invoice lines are immutable'); END;
CREATE TABLE IF NOT EXISTS audit(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, store_id TEXT NOT NULL, t INTEGER NOT NULL,
  type TEXT NOT NULL, user TEXT NOT NULL, det TEXT NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL${cols('audit')});
CREATE INDEX IF NOT EXISTS ix_audit ON audit(store_id,seq);
CREATE TABLE IF NOT EXISTS origins(
  store_id TEXT NOT NULL, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(store_id,name));
CREATE TABLE IF NOT EXISTS amanat(
  item_id TEXT PRIMARY KEY, store_id TEXT NOT NULL, customer TEXT NOT NULL, phone TEXT, reason TEXT NOT NULL,
  due TEXT NOT NULL, signature TEXT, t INTEGER NOT NULL, returned_at INTEGER, returned_by TEXT${cols('amanat')});
CREATE INDEX IF NOT EXISTS ix_amanat ON amanat(store_id,returned_at);
CREATE TABLE IF NOT EXISTS reviews(
  store_id TEXT NOT NULL, seq INTEGER NOT NULL, by TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY(store_id,seq));
CREATE TABLE IF NOT EXISTS ops(
  store_id TEXT NOT NULL, op_id TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(store_id,op_id));
CREATE TABLE IF NOT EXISTS conflicts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, store_id TEXT NOT NULL, op_id TEXT NOT NULL, reason TEXT NOT NULL,
  op TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', t INTEGER NOT NULL, resolved_by TEXT, note TEXT${cols('conflicts')});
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
  id TEXT NOT NULL, store_id TEXT NOT NULL, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1${cols('branches')}, PRIMARY KEY(store_id,id));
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
CREATE TABLE IF NOT EXISTS plans(
  id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1, visible INTEGER NOT NULL DEFAULT 1, internal INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0,
  trial_eligible INTEGER NOT NULL DEFAULT 1, max_branches INTEGER, max_users INTEGER, features TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS plan_prices(
  id INTEGER PRIMARY KEY AUTOINCREMENT, plan_id TEXT NOT NULL REFERENCES plans(id), period TEXT NOT NULL CHECK(period IN ('month','quarter','year')),
  price_iqd INTEGER NOT NULL CHECK(price_iqd >= 0), active INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_plan_prices ON plan_prices(plan_id, period, active, version);
CREATE TABLE IF NOT EXISTS subscriptions(
  store_id TEXT PRIMARY KEY REFERENCES stores(id), plan_id TEXT NOT NULL REFERENCES plans(id), kind TEXT NOT NULL CHECK(kind IN ('trial','paid','partner')),
  period TEXT, price_snapshot TEXT NOT NULL DEFAULT '{}', started_at INTEGER NOT NULL, trial_ends_at INTEGER, period_start INTEGER, period_end INTEGER, grace_ends_at INTEGER,
  suspended INTEGER NOT NULL DEFAULT 0, suspended_at INTEGER, suspended_reason TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0, cancel_reason TEXT, cancel_note TEXT, cancel_requested_at INTEGER,
  pending_plan_id TEXT, pending_period TEXT, last_status TEXT, notes TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS subscription_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT, store_id TEXT NOT NULL, t INTEGER NOT NULL, type TEXT NOT NULL, actor TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', before TEXT, after TEXT);
CREATE INDEX IF NOT EXISTS ix_sub_events ON subscription_events(store_id, t);
CREATE TABLE IF NOT EXISTS platform_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS subev_no_update BEFORE UPDATE ON subscription_events BEGIN SELECT RAISE(ABORT,'events are append-only'); END;
CREATE TRIGGER IF NOT EXISTS subev_no_delete BEFORE DELETE ON subscription_events BEGIN SELECT RAISE(ABORT,'events are append-only'); END;
-- ===== لوحة مالك المنصة =====
CREATE TABLE IF NOT EXISTS platform_admins(
  id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','support','finance')),
  totp_secret TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, last_login INTEGER, created_at INTEGER NOT NULL${cols('platform_admins')});
CREATE TABLE IF NOT EXISTS platform_audit(
  id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, admin_id TEXT, admin_name TEXT NOT NULL, role TEXT NOT NULL, action TEXT NOT NULL,
  store_id TEXT, target TEXT, before TEXT, after TEXT, reason TEXT NOT NULL DEFAULT '', ip TEXT);
CREATE INDEX IF NOT EXISTS ix_platform_audit ON platform_audit(t);
CREATE TRIGGER IF NOT EXISTS paud_no_update BEFORE UPDATE ON platform_audit BEGIN SELECT RAISE(ABORT,'platform audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS paud_no_delete BEFORE DELETE ON platform_audit BEGIN SELECT RAISE(ABORT,'platform audit is append-only'); END;
-- P5-S1.1: لقطة كل متجر اليومية لمالك المنصة (append-only، والتصحيح صف جديد بـ rev تالٍ وسبب). و0006_daily_snapshots.sql في PostgreSQL
CREATE TABLE IF NOT EXISTS store_daily_snapshots(
  store_id TEXT NOT NULL REFERENCES stores(id), day TEXT NOT NULL CHECK(length(day) = 10), rev INTEGER NOT NULL CHECK(rev >= 1),
  status TEXT NOT NULL CHECK(status IN ('none','trial','active','cancelled_pending','grace','readonly','expired','suspended')),
  plan_id TEXT, plan_code TEXT, kind TEXT, period TEXT, price_iqd INTEGER CHECK(price_iqd >= 0), mrr_iqd INTEGER NOT NULL DEFAULT 0 CHECK(mrr_iqd >= 0),
  branches INTEGER NOT NULL DEFAULT 0, users INTEGER NOT NULL DEFAULT 0, last_activity INTEGER, open_orders INTEGER NOT NULL DEFAULT 0,
  taken_at INTEGER NOT NULL, taken_by TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '' CHECK((rev = 1) = (reason = '')),
  PRIMARY KEY(store_id, day, rev));
CREATE INDEX IF NOT EXISTS ix_snap_day ON store_daily_snapshots(day);
CREATE TRIGGER IF NOT EXISTS snap_no_update BEFORE UPDATE ON store_daily_snapshots BEGIN SELECT RAISE(ABORT,'snapshots are append-only'); END;
CREATE TRIGGER IF NOT EXISTS snap_no_delete BEFORE DELETE ON store_daily_snapshots BEGIN SELECT RAISE(ABORT,'snapshots are append-only'); END;
-- P4-S.1: رسائل المنصة إلى المتاجر داخل التطبيق، وتسليمها وقراءتها (append-only). و0007_messages.sql في PostgreSQL
CREATE TABLE IF NOT EXISTS platform_messages(
  id TEXT NOT NULL PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('info','warning','promo','maintenance','critical')),
  target TEXT NOT NULL DEFAULT '{"all":true}', starts_at INTEGER NOT NULL, ends_at INTEGER, dismissible INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK(status IN ('draft','scheduled','active','expired','cancelled')),
  source TEXT NOT NULL DEFAULT 'admin' CHECK(source IN ('admin','lifecycle')), lifecycle_key TEXT UNIQUE,
  created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL${cols('platform_messages')},
  CHECK(ends_at IS NULL OR ends_at > starts_at), CHECK((source = 'lifecycle') = (lifecycle_key IS NOT NULL)));
CREATE INDEX IF NOT EXISTS ix_pmsg_status ON platform_messages(status, starts_at);
CREATE TABLE IF NOT EXISTS message_deliveries(
  store_id TEXT NOT NULL REFERENCES stores(id), message_id TEXT NOT NULL REFERENCES platform_messages(id),
  channel TEXT NOT NULL DEFAULT 'in_app' CHECK(channel IN ('in_app')), delivered_at INTEGER NOT NULL, PRIMARY KEY(store_id, message_id, channel));
CREATE INDEX IF NOT EXISTS ix_msg_deliv_msg ON message_deliveries(message_id);
CREATE TABLE IF NOT EXISTS message_reads(
  store_id TEXT NOT NULL REFERENCES stores(id), message_id TEXT NOT NULL REFERENCES platform_messages(id),
  user_id TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('read','dismissed')), t INTEGER NOT NULL, PRIMARY KEY(store_id, message_id, user_id, action));
CREATE INDEX IF NOT EXISTS ix_msg_reads_msg ON message_reads(message_id);
CREATE TRIGGER IF NOT EXISTS mdel_no_update BEFORE UPDATE ON message_deliveries BEGIN SELECT RAISE(ABORT,'message deliveries are append-only'); END;
CREATE TRIGGER IF NOT EXISTS mdel_no_delete BEFORE DELETE ON message_deliveries BEGIN SELECT RAISE(ABORT,'message deliveries are append-only'); END;
CREATE TRIGGER IF NOT EXISTS mread_no_update BEFORE UPDATE ON message_reads BEGIN SELECT RAISE(ABORT,'message reads are append-only'); END;
CREATE TRIGGER IF NOT EXISTS mread_no_delete BEFORE DELETE ON message_reads BEGIN SELECT RAISE(ABORT,'message reads are append-only'); END;
-- BM.2 (0014_branch_manager.sql): كل اسم دخول كان لمستخدم قبل تغييره، محجوزاً له في المتجر، للإضافة فقط
CREATE TABLE IF NOT EXISTS user_names(
  store_id TEXT NOT NULL REFERENCES stores(id), name TEXT NOT NULL, user_id TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY(store_id, name));
CREATE INDEX IF NOT EXISTS ix_user_names_user ON user_names(store_id, user_id);
CREATE TRIGGER IF NOT EXISTS uname_no_update BEFORE UPDATE ON user_names BEGIN SELECT RAISE(ABORT,'user names are append-only'); END;
CREATE TRIGGER IF NOT EXISTS uname_no_delete BEFORE DELETE ON user_names BEGIN SELECT RAISE(ABORT,'user names are append-only'); END;
-- INV.2 (0016_doc_counters.sql): آخر رقم أُعطي لكل (متجر، فرع، نوع، سنة بغداد)، يزيد في معاملة العملية المقفلة، ولا يُحذف
CREATE TABLE IF NOT EXISTS doc_counters(
  store_id TEXT NOT NULL REFERENCES stores(id), branch_id TEXT NOT NULL, kind TEXT NOT NULL, year INTEGER NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY(store_id, branch_id, kind, year));
CREATE TRIGGER IF NOT EXISTS dcount_no_delete BEFORE DELETE ON doc_counters BEGIN SELECT RAISE(ABORT,'document counters are never deleted'); END;
-- L.1 (0027_store_logo.sql): the store's optional logo, one row per store off stores, never deleted: removing sets bytes NULL, size 0, ver ''
CREATE TABLE IF NOT EXISTS store_logos(
  store_id TEXT NOT NULL PRIMARY KEY REFERENCES stores(id), mime TEXT NOT NULL DEFAULT '' CHECK(mime IN ('','image/png','image/jpeg','image/webp')),
  bytes BLOB, ver TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
  CHECK((bytes IS NULL AND mime='' AND ver='' AND size=0) OR (bytes IS NOT NULL AND mime<>'' AND length(ver)=16 AND size=length(bytes) AND size BETWEEN 1 AND 102400)));
CREATE TRIGGER IF NOT EXISTS slogo_no_delete BEFORE DELETE ON store_logos BEGIN SELECT RAISE(ABORT,'store logos are replaced, never deleted'); END;
-- INV.4 (0017_sale_returns.sql): مرتجع البيع مستند جديد برقم R، وسطر لكل قطعة مرتجعة بمبلغها، للإضافة فقط، والقطعة لمرتجع واحد
CREATE TABLE IF NOT EXISTS sale_returns(
  id TEXT NOT NULL, store_id TEXT NOT NULL REFERENCES stores(id), no TEXT NOT NULL, invoice_id TEXT NOT NULL, t INTEGER NOT NULL,
  by TEXT NOT NULL, total INTEGER NOT NULL, branch_id TEXT NOT NULL DEFAULT 'main', device TEXT${cols('sale_returns')},
  PRIMARY KEY(store_id, id), UNIQUE(store_id, no));
CREATE INDEX IF NOT EXISTS ix_sale_returns_invoice ON sale_returns(store_id, invoice_id);
CREATE TABLE IF NOT EXISTS sale_return_lines(
  return_id TEXT NOT NULL, line_no INTEGER NOT NULL, store_id TEXT NOT NULL REFERENCES stores(id), invoice_id TEXT NOT NULL,
  item_id TEXT NOT NULL, total INTEGER NOT NULL, PRIMARY KEY(store_id, return_id, line_no), UNIQUE(store_id, invoice_id, item_id));
CREATE TRIGGER IF NOT EXISTS ret_no_update BEFORE UPDATE ON sale_returns BEGIN SELECT RAISE(ABORT,'sale returns are immutable'); END;
CREATE TRIGGER IF NOT EXISTS ret_no_delete BEFORE DELETE ON sale_returns BEGIN SELECT RAISE(ABORT,'sale returns are immutable'); END;
CREATE TRIGGER IF NOT EXISTS retl_no_update BEFORE UPDATE ON sale_return_lines BEGIN SELECT RAISE(ABORT,'sale return lines are immutable'); END;
CREATE TRIGGER IF NOT EXISTS retl_no_delete BEFORE DELETE ON sale_return_lines BEGIN SELECT RAISE(ABORT,'sale return lines are immutable'); END;
-- FX.5b (0019_login_guard.sql): عدّادات محاولات الدخول الفاشلة لكل IP ولكل زوج (IP وحساب)، بقفل يتضاعف عند كل تكرار. بلا بيانات متجر
CREATE TABLE IF NOT EXISTS login_guard(k TEXT NOT NULL PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, locks INTEGER NOT NULL DEFAULT 0, lock_until INTEGER NOT NULL DEFAULT 0, t INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_login_guard_t ON login_guard(t);
-- M3.4c.0: ما طُبع له ملصق من القطع (آخر وقت ومن طبعه وكم مرة)، ليعرفه كل جهاز في المتجر. و0005_labels.sql في PostgreSQL
CREATE TABLE IF NOT EXISTS item_labels(store_id TEXT NOT NULL, item_id TEXT NOT NULL, t INTEGER NOT NULL, by TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(store_id,item_id));
CREATE TABLE IF NOT EXISTS store_meta(store_id TEXT PRIMARY KEY, tags TEXT NOT NULL DEFAULT '[]', notes TEXT NOT NULL DEFAULT '', governorate TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS legal_documents(
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('terms','privacy','refund')), version INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('draft','published','archived')), requires_reacceptance INTEGER NOT NULL DEFAULT 0, published_at INTEGER, created_by TEXT, created_at INTEGER NOT NULL,
  UNIQUE(kind, version));
CREATE TRIGGER IF NOT EXISTS legal_immutable BEFORE UPDATE OF title, body, kind, version ON legal_documents WHEN OLD.status != 'draft' BEGIN SELECT RAISE(ABORT,'published legal documents are immutable'); END;
CREATE TRIGGER IF NOT EXISTS legal_no_delete BEFORE DELETE ON legal_documents WHEN OLD.status != 'draft' BEGIN SELECT RAISE(ABORT,'published legal documents cannot be deleted'); END;
CREATE TABLE IF NOT EXISTS legal_acceptances(
  id INTEGER PRIMARY KEY AUTOINCREMENT, store_id TEXT NOT NULL, user_id TEXT, kind TEXT NOT NULL, version INTEGER NOT NULL, accepted_at INTEGER NOT NULL, ip TEXT);
CREATE INDEX IF NOT EXISTS ix_legal_acc ON legal_acceptances(store_id, kind);
-- ===== المدفوعات اليدوية والإيصالات والاسترداد =====
CREATE TABLE IF NOT EXISTS payment_methods(
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('zaincash','visa','mastercard','bank','other')), label TEXT NOT NULL, instructions TEXT NOT NULL DEFAULT '',
  account_holder TEXT NOT NULL DEFAULT '', account_ref TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS payment_orders(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('subscribe','renew','upgrade')), plan_id TEXT NOT NULL, period TEXT NOT NULL,
  amount_iqd INTEGER NOT NULL CHECK(amount_iqd >= 0), price_snapshot TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK(status IN ('pending','submitted','approved','rejected','expired','cancelled')), provider TEXT NOT NULL DEFAULT 'manual', provider_ref TEXT, idempotency_key TEXT,
  created_by TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, submitted_at INTEGER, decided_at INTEGER, decided_by TEXT, decision_reason TEXT, receipt_no TEXT${cols('payment_orders')});
CREATE UNIQUE INDEX IF NOT EXISTS ux_pay_idem ON payment_orders(store_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_pay_status ON payment_orders(status, created_at);
CREATE INDEX IF NOT EXISTS ix_pay_store ON payment_orders(store_id, created_at);
CREATE TABLE IF NOT EXISTS payment_submissions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL UNIQUE, method TEXT NOT NULL, reference_no TEXT NOT NULL, paid_at INTEGER NOT NULL, amount_claimed INTEGER NOT NULL,
  proof_path TEXT NOT NULL, proof_mime TEXT NOT NULL, proof_hash TEXT NOT NULL, policy_version INTEGER, submitted_by TEXT, submitted_at INTEGER NOT NULL, flags TEXT NOT NULL DEFAULT '[]',
  UNIQUE(method, reference_no));
CREATE TABLE IF NOT EXISTS receipts(no TEXT PRIMARY KEY, store_id TEXT NOT NULL, order_id TEXT NOT NULL UNIQUE, issued_at INTEGER NOT NULL, amount_iqd INTEGER NOT NULL, snapshot TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS rcpt_no_update BEFORE UPDATE ON receipts BEGIN SELECT RAISE(ABORT,'receipts are immutable'); END;
CREATE TRIGGER IF NOT EXISTS rcpt_no_delete BEFORE DELETE ON receipts BEGIN SELECT RAISE(ABORT,'receipts are immutable'); END;
CREATE TABLE IF NOT EXISTS receipt_counters(year INTEGER PRIMARY KEY, last INTEGER NOT NULL);
-- C.1 (0026_coupons.sql): subscription coupons. A coupon is platform data, deactivated and never deleted, its terms locked after the
-- first reservation; a reservation is a store row that only moves reserved -> used or released, never deleted, one open or used per store
CREATE TABLE IF NOT EXISTS coupons(
  id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('percent','fixed')), value INTEGER NOT NULL CHECK(value > 0),
  max_uses INTEGER NOT NULL CHECK(max_uses > 0), reserved INTEGER NOT NULL DEFAULT 0 CHECK(reserved >= 0), used INTEGER NOT NULL DEFAULT 0 CHECK(used >= 0),
  plan_ids TEXT NOT NULL DEFAULT '[]', periods TEXT NOT NULL DEFAULT '[]', expires_on TEXT, active INTEGER NOT NULL DEFAULT 1, note TEXT NOT NULL DEFAULT '',
  created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  CHECK(reserved + used <= max_uses), CHECK(kind <> 'percent' OR value <= 100));
CREATE TRIGGER IF NOT EXISTS cpn_terms BEFORE UPDATE ON coupons WHEN OLD.reserved + OLD.used > 0 AND (NEW.code IS NOT OLD.code OR NEW.kind IS NOT OLD.kind
  OR NEW.value IS NOT OLD.value OR NEW.plan_ids IS NOT OLD.plan_ids OR NEW.periods IS NOT OLD.periods) BEGIN SELECT RAISE(ABORT,'coupon terms are locked after first use'); END;
CREATE TRIGGER IF NOT EXISTS cpn_no_delete BEFORE DELETE ON coupons BEGIN SELECT RAISE(ABORT,'coupons are deactivated, never deleted'); END;
CREATE TABLE IF NOT EXISTS coupon_redemptions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, coupon_id TEXT NOT NULL REFERENCES coupons(id), store_id TEXT NOT NULL REFERENCES stores(id),
  order_id TEXT NOT NULL UNIQUE REFERENCES payment_orders(id), status TEXT NOT NULL CHECK(status IN ('reserved','used','released')),
  list_price_iqd INTEGER NOT NULL CHECK(list_price_iqd > 0), discount_iqd INTEGER NOT NULL CHECK(discount_iqd > 0 AND discount_iqd < list_price_iqd),
  created_at INTEGER NOT NULL, decided_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS ux_coupon_store ON coupon_redemptions(coupon_id, store_id) WHERE status IN ('reserved','used');
CREATE INDEX IF NOT EXISTS ix_coupon_red_store ON coupon_redemptions(store_id, status);
CREATE INDEX IF NOT EXISTS ix_coupon_red_coupon ON coupon_redemptions(coupon_id, created_at);
CREATE TRIGGER IF NOT EXISTS cred_move BEFORE UPDATE ON coupon_redemptions WHEN NOT (OLD.status = 'reserved' AND NEW.status IN ('used','released')
  AND NEW.id = OLD.id AND NEW.coupon_id = OLD.coupon_id AND NEW.store_id = OLD.store_id AND NEW.order_id = OLD.order_id
  AND NEW.list_price_iqd = OLD.list_price_iqd AND NEW.discount_iqd = OLD.discount_iqd AND NEW.created_at = OLD.created_at)
  BEGIN SELECT RAISE(ABORT,'coupon redemptions only move from reserved to used or released'); END;
CREATE TRIGGER IF NOT EXISTS cred_no_delete BEFORE DELETE ON coupon_redemptions BEGIN SELECT RAISE(ABORT,'coupon redemptions are kept'); END;
CREATE TABLE IF NOT EXISTS refund_requests(
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL, order_id TEXT NOT NULL, reason TEXT NOT NULL CHECK(reason IN ('duplicate','wrong_amount','outage')), details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('new','approved','rejected')), decided_by TEXT, decision_reason TEXT, refund_amount INTEGER, refund_method TEXT, refund_ref TEXT, refunded_at INTEGER,
  subscription_action TEXT CHECK(subscription_action IN ('cancel_now','stop_renewal','none')), flags TEXT NOT NULL DEFAULT '[]', created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS ux_refund_open ON refund_requests(order_id) WHERE status IN ('new','approved');
-- P5-S2.2 (PERF-4): قراءة فترة عبر المتاجر للمقاييس، كما في 0009_metrics.sql
CREATE INDEX IF NOT EXISTS ix_sub_events_t ON subscription_events(t);
CREATE INDEX IF NOT EXISTS ix_pay_decided ON payment_orders(decided_at);
CREATE INDEX IF NOT EXISTS ix_refund_refunded ON refund_requests(refunded_at);
-- الدفعة 4 PR 4.7 (PERF-1): فهرس يبدأ بـ store_id للجداول الخمسة التي لم يكن لها فهرس كهذا، فتصل إليها سياسة RLS على PostgreSQL
-- بالفهرس لا بمسح كامل (الترحيل 0002 يضيف الفهارس نفسها). غير فريدة، فلا تغيّر سلوكاً.
CREATE INDEX IF NOT EXISTS ix_apikeys_store ON api_keys(store_id,created_at);
CREATE INDEX IF NOT EXISTS ix_conflicts_store ON conflicts(store_id,status,id);
CREATE INDEX IF NOT EXISTS ix_recfb_store ON rec_feedback(store_id,cat);
CREATE INDEX IF NOT EXISTS ix_receipts_store ON receipts(store_id,issued_at);
CREATE INDEX IF NOT EXISTS ix_refund_store ON refund_requests(store_id,created_at);
-- سجل التدقيق والفواتير: للإضافة فقط على مستوى قاعدة البيانات نفسها
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS inv_no_update BEFORE UPDATE ON invoices BEGIN SELECT RAISE(ABORT,'invoices are immutable'); END;
CREATE TRIGGER IF NOT EXISTS inv_no_delete BEFORE DELETE ON invoices BEGIN SELECT RAISE(ABORT,'invoices are immutable'); END;
`;

// ترحيل قاعدة أُنشئت قبل دعم 9/14/22 و«مُسلَّمة»: إعادة بناء جدول القطع مع حفظ كل البيانات (الأعمدة المشتركة)
async function migrate(raw) {
  const r = raw.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='items'").get();
  if (!r || r.sql.includes('مُسلَّمة')) return;
  raw.exec('BEGIN');
  try {
    raw.exec('DROP INDEX IF EXISTS ix_items_store; DROP INDEX IF EXISTS ix_items_updated; ALTER TABLE items RENAME TO items_old;');
    raw.exec(SCHEMA);
    const oc = raw.prepare('PRAGMA table_info(items_old)').all().map((c) => c.name).join(',');
    raw.exec(`INSERT INTO items(${oc}) SELECT ${oc} FROM items_old; DROP TABLE items_old;`);
    raw.exec('COMMIT');
  } catch (e) { raw.exec('ROLLBACK'); throw e; }
}

// BM.2: قاعدة أُنشئت قبل دور «مدير فرع» فيها قيد users.role القديم، وSQLite لا يغيّر القيد إلا بإعادة بناء الجدول: نصّ الجدول نفسه
// بالقيد الجديد، ونسخ كل الصفوف بأعمدتها كلها، في معاملة واحدة، مرة واحدة. ولا جدول يشير إلى users، وفهرس Google يُحذف مع الجدول القديم ويُعاد في open().
async function widenRoles(raw) {
  const r = raw.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get();
  const OLD = "CHECK(role IN('owner','seller','accountant'))";
  if (!r || !r.sql.includes(OLD)) return;
  const sql = r.sql.replace(OLD, "CHECK(role IN('owner','seller','accountant','manager'))").replace(/^CREATE TABLE (IF NOT EXISTS )?users\s*\(/, 'CREATE TABLE users_new(');
  if (!sql.startsWith('CREATE TABLE users_new(')) throw new Error('users: unexpected table definition');
  raw.exec('BEGIN');
  try {
    raw.exec(sql);
    const cols = raw.prepare('PRAGMA table_info(users)').all().map((c) => c.name).join(',');
    raw.exec(`INSERT INTO users_new(${cols}) SELECT ${cols} FROM users; DROP TABLE users; ALTER TABLE users_new RENAME TO users;`);
    raw.exec('COMMIT');
  } catch (e) { raw.exec('ROLLBACK'); throw e; }
}

async function addCols(raw) {
  for (const [t, list] of Object.entries(EXTRA)) {
    const have = new Set(raw.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
    for (const c of list) if (!have.has(c.split(' ')[0])) raw.exec(`ALTER TABLE ${t} ADD COLUMN ${c}`);
  }
}

async function open(file = ':memory:') {
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  await migrate(raw);
  raw.exec(SCHEMA);
  await addCols(raw);
  await widenRoles(raw);
  // ix_wa_supplier وix_wa_workshop: P4-S.4 (0011_wa_partners.sql)، بعد addCols لأن العمودين يُضافان فيها
  // L.13.3 (0024_verify_token.sql): رمز التحقق فريد حين يُكتب، بعد addCols لأن العمودين يُضافان فيها
  raw.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_inv_verify ON invoices(verify_token) WHERE verify_token IS NOT NULL; CREATE UNIQUE INDEX IF NOT EXISTS ux_ret_verify ON sale_returns(verify_token) WHERE verify_token IS NOT NULL; ' +
    'CREATE INDEX IF NOT EXISTS ix_users_gsub ON users(google_sub); CREATE INDEX IF NOT EXISTS ix_wa_supplier ON wa_queue(store_id,supplier_id); CREATE INDEX IF NOT EXISTS ix_wa_workshop ON wa_queue(store_id,workshop_id)' +
    // BM.4 (0015_branch_scope.sql): قراءات الفرع للتدقيق والتعارضات، بعد addCols لأن العمودين يُضافان فيها
    '; CREATE INDEX IF NOT EXISTS ix_audit_branch ON audit(store_id,branch_id,seq); CREATE INDEX IF NOT EXISTS ix_conflicts_branch ON conflicts(store_id,branch_id,status,id)' +
    // INV.2 (0016_doc_counters.sql): رقم واحد لفرع واحد في المتجر، بعد addCols لأن العمود يُضاف فيها
    '; CREATE UNIQUE INDEX IF NOT EXISTS ux_branches_no ON branches(store_id,no)');
  raw.exec('UPDATE items SET added_at=updated_at WHERE added_at IS NULL');
  raw.exec('INSERT INTO origins(store_id,name,active) SELECT DISTINCT store_id, origin, 1 FROM wages WHERE true ON CONFLICT DO NOTHING');
  raw.exec("INSERT INTO branches(id,store_id,name,active) SELECT 'main', id, 'الفرع الرئيسي', 1 FROM stores WHERE true ON CONFLICT DO NOTHING");
  // المقبض الخام: يلفّه clientOf(db) وتستعمله الاختبارات متزامناً؛ المعاملات عبر clientOf(db).tx (أُزيل غلاف transaction الميت في 3a PR 9)
  const db = {
    prepare: (sql) => raw.prepare(sql),
    exec: (sql) => raw.exec(sql),
  };
  await require('./lib/domain/billing.ts').bootstrap(db); // باقات افتراضية + اشتراك «شريك» لكل متجر قائم
  await require('./lib/domain/legal.ts').seed(db); // نص سياسة الاسترداد كأول إصدار منشور
  return db;
}

// BK.3 (docs/migration-plan.md «15. BK»): ملف نسخة يُفتح للقراءة وحدها (للفحص قبل الاستعادة)، ونسخه إلى ملف القاعدة الحي بواجهة النسخ
// في SQLite. هنا لأن node:sqlite يُستورد في db.js وحده (حارس الجسر في test-pg/bridge-scan.test.js)، والمقبض المفتوح يُغلق بعد الاستعمال.
// BK.5: ملف قد يأتي من خارج الخادم، فلا يُوثَق بمخططه (trusted_schema=OFF: لا دالة ولا منظر منه يعمل بثقة)
const openReadOnly = (file) => { const d = new DatabaseSync(file, { readOnly: true }); try { d.exec('PRAGMA trusted_schema=OFF'); } catch (e) { d.close(); throw e; } return d; };
async function copyInto(from, toPath) { const src = openReadOnly(from); try { return await sqliteBackup(src, toPath); } finally { src.close(); } }

module.exports = { open, SCHEMA, EXTRA, openReadOnly, copyInto };
