'use strict';
// P8a.4 (SEC-1، docs/migration-plan.md «14. FX ثم P8a»): مهمة الإقلاع rekeyV1 (lib/domain/rekey.ts) تعيد تشفير كل نص v1: قائم بـ v2،
// على SQLite وPostgreSQL (بدور التطبيق تحت RLS لمفتاح المتجر): مفتاح IQWealth في stores.iqw_key ومرجع الحساب في payment_methods،
// والنص v2 والفارغ لا يُلمسان، وتشغيلها مرتين لا يغيّر شيئاً، والنص الذي لا يُفكّ يبقى كما هو ويُعدّ، والكتابة مقارنة ثم وضع فلا تكتب
// فوق تغيير جاء بعد القراءة، والإقلاع يستدعيها قبل createApp. ويُشغَّل مع test:pg (منفصل عن الـ 412).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const J = 'r'.repeat(40); // built, not a literal key-like string (gitleaks)
process.env.JWT_SECRET = J;
for (const k of ['DATA_KEY', 'JWT_SECRET_PREVIOUS', 'KEY_GEN_PAYMENT_METHOD', 'KEY_GEN_IQWEALTH_KEY']) delete process.env[k];
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const keys = require('../lib/auth/keys.ts');
const payments = require('../lib/domain/payments.ts');
const prices = require('../lib/domain/prices.ts');
const { rekeyV1 } = require('../lib/domain/rekey.ts');
const dbjs = require('../db.js');
const { withDb } = require('./lib/ops-pg.js');

const v1 = (text, prefix, root = J) => {
  const key = crypto.createHash('sha256').update(prefix + root).digest(), iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
};
const REF = 'ref-' + '24680', KEY = 'iqw-' + 'rekey0001';
const pgSql = (s) => { let i = 0; return s.replace(/\?/g, () => '$' + ++i); };

async function scenario(h, run, one, name) {
  const pm = (id) => Promise.resolve(one('SELECT account_ref FROM payment_methods WHERE id=?', [id])).then((r) => r.account_ref);
  const sk = (id) => Promise.resolve(one('SELECT iqw_key FROM stores WHERE id=?', [id])).then((r) => r.iqw_key);
  const m1 = await payments.saveMethod(h, { kind: 'visa', label: 'بطاقة', account_ref: REF });
  const m2 = await payments.saveMethod(h, { kind: 'visa', label: 'بطاقة 2', account_ref: REF });
  const m3 = await payments.saveMethod(h, { kind: 'visa', label: 'بطاقة 3', account_ref: REF });
  const m2v2 = await pm(m2.id);
  const bad = v1(REF, 'pm|', 'x'.repeat(40)); // جذر آخر: لا يُفكّ
  await run('UPDATE payment_methods SET account_ref=? WHERE id=?', [v1(REF, 'pm|'), m1.id]);
  await run('UPDATE payment_methods SET account_ref=? WHERE id=?', [bad, m3.id]);
  await run('UPDATE stores SET iqw_key=? WHERE id=?', [v1(KEY, 'dhahab-key|'), 'S1']);
  await run('UPDATE stores SET iqw_key=? WHERE id=?', ['', 'S2']);
  assert.deepEqual(await rekeyV1(h), { stores: 1, methods: 1, unreadable: 1 }, name);
  const a = await pm(m1.id), k = await sk('S1');
  assert.ok(a.startsWith('v2:' + keys.currentKid('payment-method') + ':'), name + ': ' + a.slice(0, 20));
  assert.equal(payments.unseal(a), REF, name);
  assert.ok(k.startsWith('v2:' + keys.currentKid('iqwealth-key') + ':') && !k.includes(KEY), name + ': ' + k.slice(0, 20));
  assert.equal(prices.dec(k), KEY, name);
  assert.equal(await pm(m2.id), m2v2, name + ': v2 untouched');
  assert.equal(await pm(m3.id), bad, name + ': the unreadable text stays as it is');
  assert.equal(await sk('S2'), '', name + ': empty untouched');
  assert.deepEqual(await rekeyV1(h), { stores: 0, methods: 0, unreadable: 1 }, name + ': a second run changes nothing');
  assert.equal(await pm(m1.id), a, name); assert.equal(await sk('S1'), k, name);
}

test('rekeyV1 on SQLite: v1 to v2 with the same value, v2 and empty untouched, twice changes nothing, the unreadable one kept', async () => {
  const db = await dbjs.open(':memory:');
  for (const s of ['S1', 'S2']) db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,1)').run(s, 'محل ' + s);
  await scenario(db, (s, p) => db.prepare(s).run(...p), (s, p) => db.prepare(s).get(...p), 'SQLite');
});

test('rekeyV1 on PostgreSQL as the app role under RLS, through the cross-store list and a locked store transaction', async () => {
  const { bindClient } = require('../lib/db/client-of.ts');
  await withDb(async ({ client, sql }) => {
    const h = {}; bindClient(h, client({ connection: { role: 'dhahab_app' } })); // دور التطبيق، كما في الإنتاج
    await scenario(h, (s, p) => sql.unsafe(pgSql(s), p), async (s, p) => (await sql.unsafe(pgSql(s), p))[0], 'PostgreSQL');
  }, { items: [] });
});

test('rekeyV1 writes compare-and-set: a change that lands between its read and its write is kept', async () => {
  const db = await dbjs.open(':memory:');
  db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,1)').run('S1', 'محل');
  const m = await payments.saveMethod(db, { kind: 'visa', label: 'بطاقة', account_ref: REF });
  db.prepare('UPDATE payment_methods SET account_ref=? WHERE id=?').run(v1(REF, 'pm|'), m.id);
  const fresh = payments.seal('ref-' + '11111');
  const real = payments.openV1; let hit = 0;
  // بين القراءة والكتابة يغيّر مدير المنصة المرجع (هنا: عند فكّ النص القديم)
  const c = require('../lib/db/client-of.ts').clientOf(db), run0 = c.run.bind(c);
  c.run = async (s, p) => { if (/^UPDATE payment_methods/.test(s) && !hit++) db.prepare('UPDATE payment_methods SET account_ref=? WHERE id=?').run(fresh, m.id); return run0(s, p); };
  try {
    assert.deepEqual(await rekeyV1(db), { stores: 0, methods: 0, unreadable: 0 });
    assert.equal(db.prepare('SELECT account_ref FROM payment_methods WHERE id=?').get(m.id).account_ref, fresh, 'the newer ref stays');
  } finally { c.run = run0; void real; }
});

test('the boot runs rekeyV1 after opening the database and before the app, and a failure does not stop the boot', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'api', 'boot.ts'), 'utf8');
  // PG.1: openDb (lib/db/open.ts) opens SQLite or PostgreSQL
  const open = src.indexOf('dbm.openDb()'), rk = src.indexOf("require('../domain/rekey.ts').rekeyV1(db)"), app = src.indexOf('createApp(');
  assert.ok(open > 0 && rk > open && app > rk, 'open, then rekeyV1, then createApp');
  assert.match(src.slice(rk - 40, rk + 120), /try \{ await require\('\.\.\/domain\/rekey\.ts'\)\.rekeyV1\(db\); \} catch/);
});
