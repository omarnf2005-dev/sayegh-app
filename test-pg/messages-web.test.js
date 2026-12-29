'use strict';
// P4-U.1 (docs/migration-plan.md «P4-U: PR plan»): platform messages in the web app, without React. What it proves:
//  1. the text (web/src/msg/text.ts): pieces are plain text, bold between ** and ** on one line with something inside, and line
//     breaks; markup stays text as typed (nothing is parsed as HTML), an unmatched ** and an empty **** stay as typed;
//  2. the kinds and the read limit are the server's own (KINDS and READ_MAX in lib/domain/messages.ts);
//  3. the store's view (web/src/app/notices.ts) follows the server: unreadOf() is the server's unread count, bannerOf() is the
//     warning and critical messages not dismissed (newest first, three at most and the rest as a count), listOrder() puts the unread
//     first; markRead() sends only what was shown and not yet read, in batches of 100, and the server then says the same; dismiss() is
//     the server's dismiss, and afterDismiss() is what the server returns next;
//  4. a message keeps its text as published: changing lifecycle_texts later does not change a message already written.
// SQLite in memory; run with test:pg (separate from the 412).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { open } = require('../db');
const B = require('../billing');
const M = require('../lib/domain/messages.ts');
const T = require('../web/src/msg/text.ts');
const K = require('../web/src/msg/kinds.ts');
const N = require('../web/src/app/notices.ts');

const DAY = B.DAY, T0 = Date.UTC(2026, 5, 1, 9, 30, 0);
let db;
const mk = async () => {
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(id, 'م' + id.slice(0, 8), T0);
  db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('main',?,'الرئيسي',1)").run(id);
  await B.startTrial(db, id, { now: T0 });
  return id;
};
const pub = (b, t) => M.create(db, { title: 'عنوان', body: 'نص', kind: 'info', target: { all: true }, starts_at: t, publish: true, ...b }, 'admin', t);
// what the store's page calls, run against the domain functions as the routes do
const callAs = (store, user, now) => async (method, p, body) => {
  if (method === 'GET' && p === '/messages') return { body: await M.storeMessages(db, store, user, now) };
  if (p === '/messages/read') return { body: await M.markRead(db, store, user, body.ids, now) };
  if (p === '/messages/dismiss') return { body: await M.dismiss(db, store, user, body.id, now) };
  throw new Error('unexpected ' + method + ' ' + p);
};

test('the text: plain pieces, bold and line breaks, markup stays as typed', () => {
  assert.deepEqual(T.pieces('سطر'), [{ t: 'text', v: 'سطر' }]);
  assert.deepEqual(T.pieces('أ **ب** ج'), [{ t: 'text', v: 'أ ' }, { t: 'bold', v: 'ب' }, { t: 'text', v: ' ج' }]);
  assert.deepEqual(T.pieces('أ\nب\r\nج'), [{ t: 'text', v: 'أ' }, { t: 'br' }, { t: 'text', v: 'ب' }, { t: 'br' }, { t: 'text', v: 'ج' }]);
  assert.deepEqual(T.pieces('<b>x</b> <script>alert(1)</script>'), [{ t: 'text', v: '<b>x</b> <script>alert(1)</script>' }], 'markup is text');
  assert.deepEqual(T.pieces('أ ** ب'), [{ t: 'text', v: 'أ ** ب' }], 'an unmatched ** stays');
  assert.deepEqual(T.pieces('أ **** ب'), [{ t: 'text', v: 'أ **** ب' }], 'an empty bold stays');
  assert.deepEqual(T.pieces('**أ\nب**'), [{ t: 'text', v: '**أ' }, { t: 'br' }, { t: 'text', v: 'ب**' }], 'bold does not cross a line');
  assert.deepEqual(T.pieces('**أ** و**ب**'), [{ t: 'bold', v: 'أ' }, { t: 'text', v: ' و' }, { t: 'bold', v: 'ب' }]);
  assert.deepEqual(T.pieces(''), []);
  assert.deepEqual(T.pieces('**<i>x</i>**'), [{ t: 'bold', v: '<i>x</i>' }], 'markup inside bold is still text');
});

test('the kinds and the read limit are the server\'s', () => {
  assert.deepEqual([...K.KINDS], M.KINDS);
  assert.equal(N.READ_MAX, M.READ_MAX);
  for (const k of M.KINDS) assert.ok(K.KIND_LABEL[k] && K.KIND_MARK[k] && K.KIND_TONE[k], k);
  assert.equal(K.kindOf('nope'), 'info');
});

test('the store\'s view follows the server: unread, banner, list order, read what was shown, dismiss', async () => {
  db = await open(':memory:');
  const s = await mk(), other = await mk();
  const ids = [];
  ids.push((await pub({ title: 'إشعار', kind: 'info' }, T0 + 1)).id);
  ids.push((await pub({ title: 'تنبيه ١', kind: 'warning' }, T0 + 2)).id);
  ids.push((await pub({ title: 'عاجل', kind: 'critical', dismissible: false }, T0 + 3)).id);
  ids.push((await pub({ title: 'تنبيه ٢', kind: 'warning' }, T0 + 4)).id);
  ids.push((await pub({ title: 'تنبيه ٣', kind: 'warning' }, T0 + 5)).id);
  await pub({ title: 'لمتجر آخر', kind: 'warning', target: { stores: [other] } }, T0 + 6);
  const now = T0 + DAY, call = callAs(s, 'u1', now);
  let list = await N.fetchNotices(call);
  const srv = await M.storeMessages(db, s, 'u1', now);
  assert.equal(list.length, 5, 'the store sees its five');
  assert.equal(N.unreadOf(list), srv.unread, 'unread as the server counts it');
  const b = N.bannerOf(list);
  assert.deepEqual(b.shown.map((m) => m.title), ['تنبيه ٣', 'تنبيه ٢', 'عاجل'], 'warning and critical, newest first, three');
  assert.equal(b.more, 1, 'and one more');
  assert.ok(!b.shown.some((m) => m.kind === 'info'), 'no info in the banner');
  assert.deepEqual(N.listOrder(list).map((m) => m.title).slice(0, 2), ['تنبيه ٣', 'تنبيه ٢'], 'unread newest first');
  // only what was shown is read
  list = await N.markRead(call, list, [ids[0], ids[1]]);
  const after = await M.storeMessages(db, s, 'u1', now);
  assert.deepEqual(after.messages.filter((m) => m.read).map((m) => m.id).sort(), [ids[0], ids[1]].sort(), 'the server read the two shown');
  assert.equal(N.unreadOf(list), after.unread, 'and the device agrees');
  assert.deepEqual(N.listOrder(list).slice(-2).map((m) => m.id).sort(), [ids[0], ids[1]].sort(), 'read ones last');
  assert.deepEqual(N.readBatches(list, [ids[0]]), [], 'nothing to read again');
  assert.equal((await M.storeMessages(db, s, 'u2', now)).unread, 5, 'reads are per user');
  // dismiss
  list = await N.dismissNotice(call, list, ids[3]);
  const srv2 = (await M.storeMessages(db, s, 'u1', now)).messages;
  assert.deepEqual(list.map((m) => [m.id, m.read, m.dismissed, m.banner]).sort(), srv2.map((m) => [m.id, m.read, m.dismissed, m.banner]).sort(), 'the device as the server says next');
  await assert.rejects(N.dismissNotice(call, list, ids[2]), (e) => e.code === 'NOT_DISMISSIBLE', 'a message that does not dismiss');
  assert.ok(N.bannerOf(list).shown.some((m) => m.id === ids[2]), 'and it stays in the banner');
});

test('read batches: what was shown and unread, 100 at a time', () => {
  const mkN = (i, read) => ({ id: 'm' + String(i).padStart(3, '0'), title: 't', body: 'b', kind: 'info', starts_at: i, ends_at: null, dismissible: true, delivered_at: i, read, dismissed: false, banner: false });
  const list = Array.from({ length: 250 }, (_, i) => mkN(i, i % 5 === 0));
  const shown = list.map((m) => m.id);
  const batches = N.readBatches(list, shown);
  assert.deepEqual(batches.map((x) => x.length), [100, 100]);
  assert.equal(batches.flat().length, 200, 'the 200 unread, not the 50 read');
  assert.ok(batches.flat().every((id) => !list.find((m) => m.id === id).read));
  assert.deepEqual(N.readBatches(list, ['m001', 'zzz']), [['m001']], 'only what was shown');
  const ord = N.listOrder([mkN(1, false), mkN(9, true), mkN(5, false)]);
  assert.deepEqual(ord.map((m) => m.id), ['m005', 'm001', 'm009'], 'unread first even when older, then newest');
});

test('a message keeps its text as published: lifecycle_texts changed later does not change it', async () => {
  db = await open(':memory:');
  const s = await mk();
  const end = (await db.prepare('SELECT trial_ends_at FROM subscriptions WHERE store_id=?').get(s)).trial_ends_at;
  const t = end - 2 * DAY; // within the three days before the trial ends
  await M.lifecycleTick(db, t);
  const first = (await M.storeMessages(db, s, 'u1', t)).messages.find((m) => m.kind === 'warning');
  assert.ok(first, 'a lifecycle message');
  const was = first.body;
  const S = await B.getSettings(db);
  await B.setSettings(db, { lifecycle_texts: Object.fromEntries(Object.keys(S.lifecycle_texts).map((k) => [k, 'نص جديد'])) }, t);
  await M.lifecycleTick(db, t + 60e3);
  const again = (await M.storeMessages(db, s, 'u1', t + 60e3)).messages.find((m) => m.id === first.id);
  assert.equal(again.body, was, 'the same text as published');
});

// P4-U.3: the admin form (web/src/admin/messages.ts) checks as the server does before any request, and its body is what validate()
// keeps; times are Baghdad time in the field and UTC in the body; the lifecycle labels are the server's eight keys.
const AM = require('../web/src/admin/messages.ts');
test('admin form: refused as validate() refuses, with its message; accepted as validate() keeps it; Baghdad time to UTC', () => {
  const base = { ...AM.emptyForm(T0), title: 'صيانة', body: 'سطر **عريض**\nسطر ثانٍ', kind: 'warning', starts: '2026-06-01T15:00', ends: '2026-06-02T15:00' };
  const ok = AM.bodyOf(base);
  assert.ok('body' in ok);
  assert.equal(ok.body.starts_at, Date.UTC(2026, 5, 1, 12, 0), '15:00 in Baghdad is 12:00 UTC');
  assert.equal(ok.body.ends_at, Date.UTC(2026, 5, 2, 12, 0));
  assert.equal(AM.toLocal(ok.body.starts_at), '2026-06-01T15:00', 'and back');
  assert.deepEqual(M.validate(ok.body, T0), ok.body, 'the server keeps the body as sent');
  const cases = [
    { title: '' }, { title: 'x'.repeat(121) }, { title: 'سطر\nثانٍ' }, { title: 'a <b>' }, { body: '' }, { body: 'x'.repeat(2001) },
    { body: '<script>x</script>' }, { body: 'a\u0007' }, { kind: 'other' }, { mode: 'plans', plans: [] }, { mode: 'states', states: ['nope'] },
    { mode: 'stores', stores: Array.from({ length: 501 }, (_, i) => 's' + i).join(',') }, { ends: '2026-06-01T15:00' }, { ends: '2026-06-01T14:59' },
  ];
  for (const c of cases) {
    const f = { ...base, ...c }, mine = AM.bodyOf(f);
    let server = '';
    // what the server would get from the same form: the raw texts, the target, the times
    const raw = { title: f.title, body: f.body, kind: f.kind, target: ('target' in AM.targetOf(f)) ? AM.targetOf(f).target : { [f.mode]: f.mode === 'stores' ? f.stores.split(',') : f[f.mode] }, starts_at: AM.fromLocal(f.starts), ends_at: f.ends ? AM.fromLocal(f.ends) : null, dismissible: true };
    try { M.validate(raw, T0); } catch (e) { server = e.message; }
    if (c.kind) { assert.ok('body' in mine, 'the kind comes from a select of KINDS'); assert.equal(server, 'نوع الرسالة غير صالح'); continue; }
    assert.equal(mine.error, server, JSON.stringify(c));
  }
  assert.equal(AM.fromLocal('2026-02-30T10:00'), null, 'no 30 February');
  assert.equal(AM.fromLocal('x'), null);
  const st = AM.bodyOf({ ...base, mode: 'stores', stores: 'b\na, b ،c' });
  assert.deepEqual(st.body.target, { stores: ['a', 'b', 'c'] }, 'ids by line, comma or Arabic comma, once each, sorted as the server');
  assert.deepEqual(AM.formOf({ ...st.body, id: 'm', status: 'draft', source: 'admin', created_by: 'a', created_at: 0, updated_at: 0 }).stores, 'a\nb\nc');
});

test('admin lifecycle texts: the server\'s eight keys, refused as setSettings refuses', async () => {
  db = await open(':memory:');
  const S = await B.getSettings(db);
  assert.deepEqual(Object.keys(AM.LIFE).sort(), Object.keys(S.lifecycle_texts).sort());
  assert.equal(AM.lifeProblem(S.lifecycle_texts), '', 'the defaults pass');
  for (const bad of ['', 'x'.repeat(501), 'سطر\nثانٍ', 'a <b>x</b>']) {
    const texts = { ...S.lifecycle_texts, grace: bad };
    assert.equal(AM.lifeProblem(texts), 'نص الرسالة «بدء مهلة السماح»: من 1 إلى 500 حرف، سطر واحد بلا HTML', JSON.stringify(bad));
    await assert.rejects(B.setSettings(db, { lifecycle_texts: texts }, T0), /من 1 إلى 500 حرف، سطر واحد بلا HTML/);
  }
  assert.equal(AM.lifeProblem({ ...S.lifecycle_texts, grace: 'x'.repeat(500) }), '');
});
