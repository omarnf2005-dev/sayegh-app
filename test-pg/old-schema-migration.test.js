'use strict';
// P8a.6 (docs/migration-plan.md «14. FX ثم P8a»، و10.0 البند 4): قاعدة SQLite بمخطط ما قبل الاشتراكات
// (test-pg/fixtures/pre-billing-schema.sql، من أول commit) ببيانات متجرين، يفتحها db.js الحالي فيرحّلها:
//  - كل متجر بلا اشتراك يأخذ اشتراك «شريك» من لحظة الترحيل (bootstrap في lib/domain/billing.ts، المرحلة 0: «لا يُقفل متجر قائم»)،
//    بحدث partner.assigned واحد، ويستطيع الكتابة؛ وفتح القاعدة مرة ثانية لا يضيف اشتراكاً ولا حدثاً؛
//  - لا تُفقد بيانات: عدد الصفوف في كل جدول قديم كما هو (والفرع الرئيسي والمناشئ تُضاف فوقها كما يضيفها db.js)، وأعمدة الصفوف
//    القديمة كما هي، وسلسلة بصمة التدقيق لكل متجر سليمة؛ والمخطط الجديد مطبّق (دور «مدير فرع» يُقبل في users)؛
//  - صاحب المتجر يدخل بكلمة مروره القديمة ويبيع.
// ويُشغَّل مع test:pg (SQLite وحدها، فلا قاعدة PostgreSQL «قديمة»: الإنتاج على PostgreSQL يبدأ من 0001_baseline.sql). منفصل عن الـ 412.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const { hashPw } = require('../lib/auth/password.ts');
const { verifyAudit } = require('../lib/domain/ops.ts');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const T0 = Date.UTC(2026, 5, 1, 9);
const OLD = ['stores', 'users', 'items', 'wages', 'price_history', 'invoices', 'audit', 'origins', 'customers'];

async function oldDb(file) {
  const raw = new DatabaseSync(file);
  raw.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'pre-billing-schema.sql'), 'utf8'));
  const salt = 'old-salt-0001', hash = await hashPw('old-pass-1', salt);
  for (const [s, name, i] of [['S1', 'محل الذهب القديم', 0], ['S2', 'مجوهرات الرافدين', 1]]) {
    raw.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(s, name, T0 + i);
    raw.prepare("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES(?,?,?,'owner',?,?)").run('u-' + s, s, 'المالك', salt, hash);
    raw.prepare("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES(?,?,?,'seller',?,?)").run('v-' + s, s, 'البائع', salt, hash);
    raw.prepare("INSERT INTO wages(store_id,origin,k,fee) VALUES(?,'عراقي',21,5000)").run(s);
    for (const [k, p] of [[18, 80000], [21, 100000], [24, 115000]]) raw.prepare("INSERT INTO price_history(store_id,t,k,price,by) VALUES(?,?,?,?,'المالك')").run(s, T0, k, p);
    for (let n = 1; n <= 3; n++) raw.prepare("INSERT INTO items(id,store_id,name,w,k,origin,updated_at) VALUES(?,?,?,?,21,'عراقي',?)").run(`it-${s}-${n}`, s, 'قطعة ' + n, 2.5 * n, T0);
    raw.prepare("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES(?,?,?,'sale',?,'المالك',?,?,'cash',1)").run('inv-' + s, s, '1', T0 + 60e3, JSON.stringify([{ item_id: `it-${s}-1`, total: 255000 }]), 255000);
    raw.prepare("INSERT INTO customers(id,store_id,name,phone,token,created_at) VALUES(?,?,'زبون قديم','07700000000',?,?)").run('c-' + s, s, crypto.randomBytes(16).toString('hex'), T0);
    let prev = 'GENESIS';
    for (let n = 1; n <= 3; n++) {
      const t = T0 + n * 1000, type = 'item.add', user = 'المالك', det = 'قطعة ' + n, h = sha([prev, t, type, user, det].join('|'));
      raw.prepare('INSERT INTO audit(store_id,t,type,user,det,prev,hash) VALUES(?,?,?,?,?,?,?)').run(s, t, type, user, det, prev, h); prev = h;
    }
  }
  const counts = Object.fromEntries(OLD.map((t) => [t, raw.prepare(`SELECT count(*) n FROM ${t}`).get().n]));
  const rows = Object.fromEntries(['items', 'invoices', 'audit', 'customers', 'price_history'].map((t) => [t, raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
  raw.close();
  return { counts, rows };
}

test('a pre-billing SQLite database migrates: a partner subscription per store from the migration time, no data lost, the audit chain intact', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-schema-'));
  const file = path.join(dir, 'dhahab.db');
  try {
    const before = await oldDb(file);
    assert.equal(before.counts.items, 6); assert.equal(before.counts.audit, 6);
    const t1 = Date.now();
    const db = await dbjs.open(file);
    const t2 = Date.now();
    const subs = db.prepare('SELECT store_id,kind,started_at,trial_ends_at,last_status FROM subscriptions ORDER BY store_id').all();
    assert.deepEqual(subs.map((s) => [s.store_id, s.kind, s.last_status, s.trial_ends_at]), [['S1', 'partner', 'active', null], ['S2', 'partner', 'active', null]]);
    for (const s of subs) assert.ok(s.started_at >= t1 && s.started_at <= t2, 'from the migration time');
    assert.deepEqual(db.prepare("SELECT store_id,type,actor FROM subscription_events ORDER BY store_id").all().map((e) => [e.store_id, e.type, e.actor]),
      [['S1', 'partner.assigned', 'system'], ['S2', 'partner.assigned', 'system']]);
    // لا فقد: العدد في كل جدول قديم، والصفوف القديمة بأعمدتها القديمة كما هي
    for (const t of OLD) {
      const n = db.prepare(`SELECT count(*) n FROM ${t}`).get().n;
      if (t === 'origins') assert.ok(n >= before.counts[t], t); else assert.equal(n, before.counts[t], t);
    }
    for (const [t, old] of Object.entries(before.rows)) {
      const now = db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all();
      assert.equal(now.length, old.length, t);
      old.forEach((r, i) => {
        for (const [k, v] of Object.entries(r)) {
          // items.added_at الفارغ يملؤه db.js من updated_at عند الفتح (منذ أول commit)، وما سواه كما هو
          if (t === 'items' && k === 'added_at' && v === null) assert.equal(now[i][k], r.updated_at, `${t}[${i}].${k}`);
          else assert.deepEqual(now[i][k], v, `${t}[${i}].${k}`);
        }
      });
    }
    for (const s of ['S1', 'S2']) {
      assert.deepEqual(await verifyAudit(db, s), { ok: true, count: 3 }, s + ': the old chain verifies');
      assert.equal(db.prepare("SELECT count(*) n FROM branches WHERE store_id=? AND id='main'").get(s).n, 1, s + ': the main branch');
    }
    // المخطط الجديد: دور «مدير فرع» يُقبل في users (أُعيد بناء الجدول على SQLite، BM.2)، والفهارس الجديدة موجودة
    db.prepare("INSERT INTO users(id,store_id,name,role,salt,hash,branch_id) VALUES('m-S1','S1','المدير','manager','x','y','main')").run();
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='doc_counters'").get());
    // فتح ثانٍ: لا اشتراك ولا حدث جديد
    const again = await dbjs.open(file);
    assert.equal(again.prepare('SELECT count(*) n FROM subscriptions').get().n, 2);
    assert.equal(again.prepare('SELECT count(*) n FROM subscription_events').get().n, 2);
    // صاحب المتجر يدخل بكلمة مروره القديمة ويكتب (الشريك يكتب)
    const srv = http.createServer(createApp(again, { archiveDir: path.join(dir, 'a'), uploadDir: path.join(dir, 'u'), googleClientId: '', webDir: path.join(dir, 'w') }));
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const base = `http://127.0.0.1:${srv.address().port}`;
      const post = async (p, body, tok) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: JSON.stringify(body) }); return { s: r.status, j: await r.json() }; };
      const login = await post('/auth/login', { store_id: 'S1', name: 'المالك', password: 'old-pass-1' });
      assert.equal(login.s, 200, JSON.stringify(login.j));
      const push = await post('/sync/push', { ops: [{ op_id: 'op-old-0001', type: 'price.set', t: Date.now(), payload: { prices: { 18: 81000, 21: 101000, 24: 116000 } } }] }, login.j.token);
      assert.equal(push.s, 200, JSON.stringify(push.j));
      assert.equal(push.j.results[0].status, 'applied', JSON.stringify(push.j));
      assert.equal((await verifyAudit(again, 'S1')).ok, true, 'the chain still verifies after a new line');
    } finally { await new Promise((r) => srv.close(r)); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
