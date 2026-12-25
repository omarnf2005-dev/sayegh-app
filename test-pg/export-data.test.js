'use strict';
// P3-S.3 (docs/migration-plan.md «P3-S: PR plan»): GET /export/data, the export of every store's data (decision 4: «البيانات لا تُحذف
// أبداً، والتصدير متاح دائماً»; d5 and d7, the owner's explicit decisions of 2026-12-25). What it proves:
//  1. the allowlist is whole: every store table is either exported or excluded with its reason, every column of an exported table is
//     either exported or hidden with its reason, and no exported column is a secret by its name;
//  2. no secret leaves: password salts and hashes, TOTP seeds, Google sign-in ids, API key hashes, portal tokens, the encrypted IQWealth
//     key, provider and refund references, proof paths and hashes, review flags, the platform's notes and its admins' names; and
//     another store's rows never show;
//  3. what is in it: every row of every exported table, by count, with the customers' ID photos (d5) and the notice that the file is
//     sensitive; the file is JSON, served as an attachment, and the export is written in the store's audit;
//  4. the batches (keyset on each table's key) return every row once, in key order, on single and composite keys;
//  4b. an error after the headers cuts the connection (no partial file that reads as whole);
//  5. once every 10 minutes for a store (429), the boundary on the pure function; allowed in read-only, expired and suspended (d7).
// The roles (owner only) are in test-pg/fixtures/routes.json. SQLite in memory, no database server needed; run with test:pg (separate
// from the 412). The same export on PostgreSQL under RLS is in export-data-pg.test.js.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const B = require('../billing');
const X = require('../lib/domain/export.ts');

let db, srv, base, dir, n = 0;
const call = async (p, token) => {
  const r = await fetch(base + p, { headers: token ? { authorization: 'Bearer ' + token } : {} });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
  return { s: r.status, j, text, h: r.headers };
};
const post = async (p, body) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const newStore = async () => {
  const name = 'متجر التصدير ' + (++n), pw = 'owner-pass-1';
  const reg = await post('/auth/register', { store_name: name, name: 'المالك', password: pw, password_confirm: pw, accept_legal: true });
  const login = await post('/auth/login', { store_id: reg.store_id, name: 'المالك', password: pw });
  assert.ok(login.token, JSON.stringify(reg) + ' ' + JSON.stringify(login));
  return { id: reg.store_id, token: login.token };
};
const ok = async (s) => { const r = await call('/export/data', s.token); assert.equal(r.s, 200, r.text.slice(0, 300)); return r; };
/** The store tables: every table under RLS in the migrations (0002 and later), the source of truth for what belongs to a store. */
const MIG = path.join(__dirname, '..', 'lib', 'db', 'migrations');
const storeTables = () => [...new Set(fs.readdirSync(MIG).filter((f) => f.endsWith('.sql')).flatMap((f) =>
  [...fs.readFileSync(path.join(MIG, f), 'utf8').matchAll(/ALTER TABLE (\w+) ENABLE ROW LEVEL SECURITY/g)].map((m) => m[1])))].filter((t) => !PLATFORM.includes(t));
/** Tables with a store_id column that belong to the platform, not to the store (its own audit of admin actions, and the daily
 *  snapshots of P5-S1.1, under RLS but for the platform's functions alone). */
const PLATFORM = ['platform_audit', 'store_daily_snapshots'];
const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const SECRET = /hash|salt|secret|token|key|provider_ref|refund_ref|proof_path|google_sub/; // the platform's own columns (notes, flags, admins) are held by the leak test below

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3s3-'));
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '' }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('the allowlist is whole: every store table exported or excluded, every column exported or hidden, no secret by name', () => {
  const withStoreId = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name)
    .filter((t) => colsOf(t).includes('store_id'));
  assert.deepEqual(withStoreId.filter((t) => !storeTables().includes(t) && !PLATFORM.includes(t)), [], 'every table with a store_id is under RLS or a platform table');
  const tables = storeTables(), spec = Object.keys(X.SPEC), excl = Object.keys(X.EXCLUDED);
  assert.deepEqual([...spec, ...excl].sort(), [...tables].sort(), 'each store table is in SPEC or EXCLUDED');
  assert.deepEqual(spec.filter((t) => excl.includes(t)), [], 'never both');
  for (const t of excl) assert.ok(X.EXCLUDED[t].length > 5, t + ': a reason');
  for (const [t, s] of Object.entries(X.SPEC)) {
    const hidden = Object.keys(s.hide || {});
    for (const h of hidden) assert.ok(s.hide[h].length > 3, t + '.' + h + ': a reason');
    assert.deepEqual(s.cols.filter((c) => hidden.includes(c)), [], t + ': a column is exported or hidden, not both');
    const all = colsOf(t).filter((c) => c !== 'store_id' || t === 'stores');
    assert.deepEqual([...s.cols, ...hidden].sort(), [...all].sort(), t + ': every column is classified');
    for (const k of s.key) assert.ok(s.cols.includes(k), t + ': the key ' + k + ' is exported');
    for (const c of s.cols) if (SECRET.test(c)) assert.ok(t === 'audit' && c === 'hash', t + '.' + c + ' looks secret'); // the audit chain's hash proves the log, it opens nothing
  }
  assert.ok(X.SPEC.subscription_events.map, 'subscription_events reads actor only to name who acted');
  assert.ok(X.SPEC.customers.cols.includes('id_image'), 'd5: the ID photos are exported');
});

test('no secret leaves, another store never shows, and every row of every table is there with the notice', async () => {
  const s = await newStore(), o = await newStore();
  const mark = 'سرّ-' + crypto.randomUUID(), other = 'آخر-' + crypto.randomUUID();
  const secrets = [];
  const sec = (v) => { secrets.push(v); return v; };
  const seed = (store, tag) => {
    const id = () => crypto.randomUUID();
    db.prepare('UPDATE users SET totp_secret=?, google_sub=? WHERE store_id=?').run(sec(tag + '-totp'), sec(tag + '-gsub'), store);
    for (const u of db.prepare('SELECT salt,hash FROM users WHERE store_id=?').all(store)) secrets.push(u.salt, u.hash);
    db.prepare('UPDATE stores SET iqw_key=? WHERE id=?').run(sec(tag + '-iqwkey'), store);
    db.prepare("INSERT INTO api_keys(id,store_id,name,prefix,key_hash,sandbox,scopes,created_at,active) VALUES(?,?,'مفتاح','dk_ab',?,0,'read',1,1)").run(id(), store, sec(tag + '-keyhash'));
    const cust = id();
    db.prepare("INSERT INTO customers(id,store_id,name,phone,id_no,token,id_image,created_at,active) VALUES(?,?,?,'0770',?,?,?,1,1)").run(cust, store, 'زبون ' + tag, 'هوية ' + tag, sec(tag + '-ctoken'), 'data:image/jpeg;base64,' + Buffer.from('صورة ' + tag).toString('base64'));
    db.prepare("INSERT INTO workshops(id,store_id,name,token) VALUES(?,?,'ورشة',?)").run(id(), store, sec(tag + '-wtoken'));
    db.prepare("INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,updated_at,added_at) VALUES(?,?,?,2.5,21,'عراقي محلي','جديد',1,1,1)").run(id(), store, 'قطعة ' + tag);
    const plan = db.prepare("SELECT id FROM plans WHERE code='pro'").get().id, order = id();
    db.prepare("INSERT INTO payment_orders(id,store_id,kind,plan_id,period,amount_iqd,price_snapshot,status,provider,provider_ref,idempotency_key,created_by,created_at,expires_at,decided_by,decision_reason) VALUES(?,?,'subscribe',?,'month',50000,'{}','rejected','manual',?,?,'u',1,2,?,'الإيصال غير واضح')")
      .run(order, store, plan, sec(tag + '-pref'), sec(tag + '-idem'), sec(tag + '-admin1'));
    db.prepare("INSERT INTO payment_submissions(order_id,method,reference_no,paid_at,amount_claimed,proof_path,proof_mime,proof_hash,submitted_at,flags) VALUES(?,'card','REF-' || ?,1,50000,?,'image/png',?,1,?)")
      .run(order, tag, sec(tag + '-proofpath'), sec(tag + '-proofhash'), sec('["' + tag + '-flag"]'));
    db.prepare("INSERT INTO refund_requests(id,store_id,order_id,reason,details,status,decided_by,refund_ref,flags,created_by,created_at,updated_at) VALUES(?,?,?,'duplicate','تفاصيل','rejected',?,?,?,'u',1,1)")
      .run(id(), store, order, sec(tag + '-admin2'), sec(tag + '-rref'), sec('["' + tag + '-rflag"]'));
    db.prepare('INSERT INTO receipts(no,store_id,order_id,issued_at,amount_iqd,snapshot) VALUES(?,?,?,1,50000,?)').run('SUB-' + tag, store, order, JSON.stringify({ store_name: 'م', plan_name: 'الاحترافية', amount_iqd: 50000, approved_by: sec(tag + '-approver'), via: 'manual' }));
    db.prepare('UPDATE subscriptions SET suspended_reason=?, notes=? WHERE store_id=?').run(sec(tag + '-susp'), sec(tag + '-snotes'), store);
    db.prepare("INSERT INTO subscription_events(store_id,t,type,actor,reason) VALUES(?,5,'admin.extended',?,?)").run(store, sec(tag + '-adminname'), sec(tag + '-adminnote'));
    db.prepare('INSERT INTO store_meta(store_id,tags,notes,governorate) VALUES(?,?,?,?)').run(store, sec(tag + '-tags'), sec(tag + '-meta'), 'بغداد');
  };
  seed(s.id, mark); const mine = secrets.length; seed(o.id, other);
  const r = await ok(s);
  assert.match(r.h.get('content-type'), /^application\/json/);
  assert.match(r.h.get('content-disposition'), /^attachment; filename="dhahab-export-\d{4}-\d{2}-\d{2}\.json"$/);
  assert.equal(r.h.get('cache-control'), 'no-store');
  for (const v of secrets.slice(0, mine)) assert.ok(!r.text.includes(v), 'a secret left: ' + v.slice(0, 40));
  assert.ok(!r.text.includes(other), 'another store\'s rows never show');
  const j = r.j;
  assert.equal(j.format, 'dhahab-export'); assert.equal(j.version, 1); assert.equal(j.store_id, s.id);
  assert.equal(j.notice, X.NOTICE); assert.match(j.notice, /حسّاسة/);
  assert.deepEqual(j.excluded, X.EXCLUDED);
  assert.deepEqual(Object.keys(j.tables), Object.keys(X.SPEC));
  for (const t of Object.keys(X.SPEC)) {
    const want = t === 'stores' ? 1 : t === 'payment_submissions'
      ? db.prepare('SELECT COUNT(*) c FROM payment_submissions WHERE order_id IN (SELECT id FROM payment_orders WHERE store_id=?)').get(s.id).c
      : db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE store_id=?`).get(s.id).c;
    assert.equal(j.tables[t].length, want, t); assert.equal(j.counts[t], want, t + ' (counts)');
    for (const row of j.tables[t]) assert.deepEqual(Object.keys(row).sort(), t === 'subscription_events' ? ['after', 'before', 'by', 'id', 'reason', 't', 'type'] : [...X.SPEC[t].cols].sort(), t);
  }
  const c = j.tables.customers.find((x) => x.name === 'زبون ' + mark);
  assert.equal(Buffer.from(c.id_image.split(',')[1], 'base64').toString(), 'صورة ' + mark, 'd5: the ID photo is in the file');
  assert.equal(c.id_no, 'هوية ' + mark);
  const ev = j.tables.subscription_events.find((e) => e.type === 'admin.extended');
  assert.equal(ev.by, 'platform'); assert.equal(ev.reason, null);
  assert.equal(j.tables.payment_submissions[0].reference_no, 'REF-' + mark, 'the store\'s own reference, as /payments/orders shows it');
  assert.equal(j.tables.payment_orders[0].decision_reason, 'الإيصال غير واضح');
  assert.deepEqual(JSON.parse(j.tables.receipts[0].snapshot), { store_name: 'م', plan_name: 'الاحترافية', amount_iqd: 50000, via: 'manual' }, 'the receipt without the approving admin\'s name');
  assert.ok(j.tables.users.length >= 1 && j.tables.users[0].has_pw === 1);
  const aud = db.prepare("SELECT user,det FROM audit WHERE store_id=? AND type='تصدير'").all(s.id).map((x) => ({ ...x }));
  assert.deepEqual(aud, [{ user: 'المالك', det: 'تصدير بيانات المتجر كاملة (ملف حسّاس)' }], 'the export is in the store\'s audit');
});

test('the batches return every row once, in key order: single keys past 500 and 25 (customers), and a composite key', async () => {
  const s = await newStore();
  db.exec('BEGIN');
  try {
  const it = db.prepare("INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,updated_at,added_at) VALUES(?,?,?,2.5,21,'عراقي محلي','جديد',1,1,1)");
  for (let i = 0; i < 1203; i++) it.run('it-' + String(i).padStart(5, '0') + '-' + crypto.randomUUID().slice(0, 4), s.id, 'قطعة ' + i);
  const cu = db.prepare('INSERT INTO customers(id,store_id,name,token,id_image,created_at) VALUES(?,?,?,?,?,1)');
  for (let i = 0; i < 61; i++) cu.run(crypto.randomUUID(), s.id, 'زبون ' + i, crypto.randomUUID(), 'data:image/jpeg;base64,AAAA');
  const iv = db.prepare("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES(?,?,?,'sale',1,'المالك','[]',1,'cash',1)");
  for (let inv = 0; inv < 3; inv++) iv.run('inv-' + inv + '-' + s.id, s.id, 'N' + inv);
  const ln = db.prepare("INSERT INTO invoice_lines(invoice_id,line_no,store_id,metal,wage,stamp,total) VALUES(?,?,?,1,0,0,1)");
  for (let inv = 0; inv < 3; inv++) for (let l = 0; l < 251; l++) ln.run('inv-' + inv + '-' + s.id, l, s.id);
  db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const j = (await ok(s)).j;
  const ids = j.tables.items.map((x) => x.id);
  assert.equal(ids.length, 1203); assert.equal(new Set(ids).size, 1203); assert.deepEqual(ids, [...ids].sort());
  assert.equal(new Set(j.tables.customers.map((x) => x.id)).size, 61);
  const keys = j.tables.invoice_lines.map((x) => [x.invoice_id, x.line_no]);
  assert.equal(keys.length, 753); assert.equal(new Set(keys.map((k) => k.join('|'))).size, 753);
  assert.deepEqual(keys, [...keys].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1])));
});

test('once every 10 minutes for a store (429), with the boundary; allowed in read-only, expired and suspended (d7); owner only', async () => {
  const s = await newStore();
  await ok(s);
  const r = await call('/export/data', s.token);
  assert.equal(r.s, 429); assert.equal(r.j.error, 'RATE_LIMITED'); assert.equal(r.j.message, 'يُصدَّر المتجر مرة كل 10 دقائق — أعد المحاولة بعد 10 دقيقة');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM audit WHERE store_id=? AND type='تصدير'").get(s.id).c, 1, 'a refused export is not audited');
  await ok(await newStore()); // another store is not limited by it
  assert.equal(X.EXPORT_EVERY_MS, 10 * 60e3);
  const t = 1e12;
  assert.equal(X.exportWaitMs(undefined, t), 0); assert.equal(X.exportWaitMs(null, t), 0);
  assert.equal(X.exportWaitMs(t, t), 600000);
  assert.equal(X.exportWaitMs(t, t + 600000 - 1), 1);
  assert.equal(X.exportWaitMs(t, t + 600000), 0);
  const ro = await newStore();
  db.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(Date.now() - B.DAY, ro.id);
  assert.equal((await B.entitlement(db, ro.id)).status, 'readonly'); await ok(ro);
  const ex = await newStore();
  db.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(Date.now() - 400 * B.DAY, ex.id);
  assert.equal((await B.entitlement(db, ex.id)).status, 'expired'); await ok(ex);
  const su = await newStore(); await B.setSuspended(db, su.id, true, { reason: 'اختبار' });
  assert.equal((await B.entitlement(db, su.id)).status, 'suspended'); await ok(su);
  assert.equal((await call('/export/data')).s, 401);
});

test('an error after the headers cuts the connection, so a partial file never reads as a whole one', async () => {
  const s = await newStore();
  db.exec('ALTER TABLE rec_feedback RENAME TO rec_feedback_gone'); // read after the first tables, once the answer has started
  const err = console.error; console.error = () => {};
  try {
    // the request or its body fails (the connection is destroyed), never a 200 with a body that ends early but parses as a closed answer
    await assert.rejects(async () => { const r = await fetch(base + '/export/data', { headers: { authorization: 'Bearer ' + s.token } }); await r.text(); });
  } finally { console.error = err; db.exec('ALTER TABLE rec_feedback_gone RENAME TO rec_feedback'); }
});
