'use strict';
// L.12.19 (docs/migration-plan.md «17. L»؛ جواب المالك 4، 2026-12-31): رسائل دورة الاشتراك بالكوردية. يثبت:
//  1. النصوص الكوردية الافتراضية (lib/i18n/life-ckb.ts) لكل حدث، بخانات العربية نفسها، والعناوين لكل حدث؛
//  2. lifecycleTick يكتب العنوان والنص الكورديين في title_ckb وbody_ckb مع العربية كما كانت، وفيها السبب والقرار، والمتجر يتسلّمهما؛
//  3. الإعداد lifecycle_texts_ckb من اللوحة بفحص lifecycle_texts نفسه، يُدمج مع الحالي، ويغيّر ما يُكتب بعده وحده.
// SQLite في الذاكرة؛ مع test:pg (منفصل عن الـ 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const B = require('../billing');
const A = require('../admin');
const msgs = require('../lib/domain/messages.ts');
const L = require('../lib/i18n/life-ckb.ts');

const DAY = B.DAY;
let db, srv, base, dir, n = 0, ownerA;
const call = async (method, p, { token, body } = {}) => {
  const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
  return { s: r.status, j, text };
};
const ok = async (method, p, token, body) => { const r = await call(method, p, { token, body }); assert.equal(r.s, 200, method + ' ' + p + ': ' + r.text.slice(0, 300)); return r.j; };
const own = () => A.makeToken(ownerA, Date.now());
const newStore = async () => {
  const name = 'متجر كوردي ' + (++n), pw = 'owner-pass-1';
  const reg = await ok('POST', '/auth/register', null, { store_name: name, name: 'المالك', password: pw, password_confirm: pw, accept_legal: true });
  const u = db.prepare("SELECT id FROM users WHERE store_id=? AND role='owner'").get(reg.store_id);
  return { id: reg.store_id, user: u.id };
};
const lifeOf = (store) => db.prepare("SELECT lifecycle_key k, title, body, title_ckb, body_ckb, status FROM platform_messages WHERE source='lifecycle' AND lifecycle_key LIKE ? ORDER BY created_at, lifecycle_key").all(store + '|%');
const sub = (store) => db.prepare('SELECT * FROM subscriptions WHERE store_id=?').get(store);
const T = B.DEFAULTS.lifecycle_texts, K = B.DEFAULTS.lifecycle_texts_ckb;
const slots = (v) => [...String(v).matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]).sort().join(',');

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'l1219-'));
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), googleClientId: '' }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  ownerA = await A.createAdmin(db, { name: 'life-ckb-owner', password: 'admin-pass-12345', role: 'owner' });
});
after(async () => { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });

test('the Kurdish defaults: a text and a title for every event, with the Arabic\'s {slots}', () => {
  assert.deepEqual(Object.keys(K).sort(), Object.keys(T).sort(), 'every event has its Kurdish text');
  assert.deepEqual(Object.keys(L.LIFE_TITLE_CKB).sort(), Object.keys(T).sort(), 'and its Kurdish title');
  for (const k of Object.keys(T)) {
    assert.equal(slots(K[k]), slots(T[k]), k);
    assert.ok(K[k].length <= 500 && K[k] === K[k].trim() && !/[<>]/.test(K[k]), k + ': within the setting\'s rule');
    assert.ok(/[ەڕڵێۆ]/.test(K[k]) && /[ەڕڵێۆ]/.test(L.LIFE_TITLE_CKB[k] + 'ە'), k + ': Sorani');
  }
});

test('lifecycleTick writes the Kurdish title and text beside the Arabic, with the reason and the decision, and the store gets them', async () => {
  const s = await newStore(), end = sub(s.id).trial_ends_at;
  await msgs.lifecycleTick(db, end - DAY);
  const m = lifeOf(s.id).find((x) => x.k.includes('|trial_1d|'));
  assert.deepEqual([m.title, m.body, m.title_ckb, m.body_ckb], ['تجربتك تنتهي غداً', T.trial_1d, L.LIFE_TITLE_CKB.trial_1d, K.trial_1d], 'the Arabic as before, and the Kurdish');
  const seen = (await msgs.storeMessages(db, s.id, s.user, end - DAY + 1)).messages.find((x) => x.title === 'تجربتك تنتهي غداً');
  assert.deepEqual([seen.title_ckb, seen.body_ckb], [L.LIFE_TITLE_CKB.trial_1d, K.trial_1d], 'the store gets the Kurdish pair (shown in Kurdish by L.12.18)');
  const now = Date.now();
  const order = (id, status, reason, at) => db.prepare('INSERT INTO payment_orders(id,store_id,kind,plan_id,period,amount_iqd,status,created_at,expires_at,decided_at,decision_reason) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, s.id, 'subscribe', sub(s.id).plan_id, 'month', 1000, status, at - 1, at + DAY, at, reason);
  order('ko-ok', 'approved', null, now - DAY);
  order('ko-no', 'rejected', 'الإيصال <b>غير واضح</b>', now - 2 * DAY);
  db.prepare("INSERT INTO refund_requests(id,store_id,order_id,reason,status,decision_reason,created_at,updated_at) VALUES('krf-1',?,'ko-ok','duplicate','approved','مبلغ مكرر',?,?)").run(s.id, now - DAY, now - DAY);
  db.prepare("INSERT INTO refund_requests(id,store_id,order_id,reason,status,created_at,updated_at) VALUES('krf-2',?,'ko-no','wrong_amount','rejected',?,?)").run(s.id, now - DAY, now - DAY);
  await msgs.lifecycleTick(db, now);
  const got = Object.fromEntries(lifeOf(s.id).map((x) => [x.k.split('|').slice(1).join('|'), x]));
  assert.deepEqual([got['pay_ok|ko-ok'].title_ckb, got['pay_ok|ko-ok'].body_ckb], [L.LIFE_TITLE_CKB.pay_ok, K.pay_ok]);
  assert.equal(got['pay_no|ko-no'].body, T.pay_no.replace('{السبب}', 'الإيصال غير واضح'), 'the Arabic as before');
  assert.equal(got['pay_no|ko-no'].body_ckb, K.pay_no.replace('{السبب}', 'الإيصال غير واضح'), 'the reason in the Kurdish text, without its markup');
  assert.equal(got['refund|krf-1:approved'].body, T.refund.replace('{القرار}', 'قُبل، مبلغ مكرر'));
  assert.equal(got['refund|krf-1:approved'].body_ckb, K.refund.replace('{القرار}', 'پەسەند کرا، مبلغ مكرر'));
  assert.equal(got['refund|krf-2:rejected'].body_ckb, K.refund.replace('{القرار}', 'ڕەت کرایەوە'));
});

test('lifecycle_texts_ckb from the console: the same rules, merged with the current texts, and new messages only', async () => {
  const bad = async (v) => { const r = await call('POST', '/admin/api/settings', { token: own(), body: { settings: { lifecycle_texts_ckb: v } } }); assert.equal(r.s, 400, JSON.stringify(v)); return r.j; };
  await bad('نص'); await bad({ nope: 'x' }); await bad({ trial_3d: '' }); await bad({ trial_3d: 'دەق <b>نوێ</b>' }); await bad({ trial_3d: 'ا'.repeat(501) }); await bad({ trial_3d: 'یەک\nدوو' });
  const before = await ok('GET', '/admin/api/settings', own());
  assert.deepEqual(before.settings.lifecycle_texts_ckb, K, 'the defaults before any edit');
  await ok('POST', '/admin/api/settings', own(), { settings: { lifecycle_texts_ckb: { trial_1d: 'دەقی ڕۆژی کۆتایی' } } });
  const r = await ok('POST', '/admin/api/settings', own(), { settings: { lifecycle_texts_ckb: { trial_3d: '  دەقێکی نوێ  ' } } });
  assert.equal(r.settings.lifecycle_texts_ckb.trial_3d, 'دەقێکی نوێ');
  assert.equal(r.settings.lifecycle_texts_ckb.trial_1d, 'دەقی ڕۆژی کۆتایی', 'an edit keeps the texts edited before');
  assert.deepEqual(r.settings.lifecycle_texts, T, 'the Arabic untouched');
  const s = await newStore(), end = sub(s.id).trial_ends_at;
  await msgs.lifecycleTick(db, end - 3 * DAY);
  assert.equal(lifeOf(s.id)[0].body_ckb, 'دەقێکی نوێ', 'a new message takes the edited text');
  await ok('POST', '/admin/api/settings', own(), { settings: { lifecycle_texts_ckb: { trial_3d: K.trial_3d, trial_1d: K.trial_1d } } });
});
