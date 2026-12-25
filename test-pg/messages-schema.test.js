'use strict';
// P4-S.1: the message tables of lib/db/migrations/0007_messages.sql and db.js (docs/migration-plan.md «P4: PR plan»), on SQLite and
// on a real PostgreSQL 16 server. Separate from `npm test` (the 412 stay untouched). Needs DATABASE_URL. What it proves:
//  1. on both databases: deliveries and reads are append-only, by the error's kind (dbErrorKind 'trigger'), not by its text; a
//     message may be cancelled by an update; the CHECKs refuse an unknown kind, status, channel or action, an end before the start,
//     and a lifecycle message without its key (or an admin message with one); the lifecycle key is unique, and a delivery or a read
//     needs its message (foreign key);
//  2. as dhahab_app on PostgreSQL: deliveries and reads follow the store in the context (its own rows only, another store's row is
//     refused), with no UPDATE or DELETE; platform messages are readable and updatable, never deleted; dhahab_msg_stats counts across
//     the stores without a context;
//  3. EXPLAIN (PERF-1): the store's current messages by ix_pmsg_status, the counts per message by ix_msg_deliv_msg and ix_msg_reads_msg.
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dbjs = require('../db.js');
const { clientOf } = require('../lib/db/client-of.ts');
const { dbErrorKind } = require('../lib/db/errors.ts');
const { withDb } = require('./lib/ops-pg.js');

const APP = 'dhahab_app';
const MSG = 'INSERT INTO platform_messages(id,title,body,kind,target,starts_at,ends_at,status,source,lifecycle_key,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)';
const msg = (o = {}) => { const m = { id: 'm1', title: 'تنبيه', body: 'نص الرسالة', kind: 'info', target: '{"all":true}', starts_at: 10, ends_at: 20, status: 'active', source: 'admin', lifecycle_key: null, ...o };
  return [m.id, m.title, m.body, m.kind, m.target, m.starts_at, m.ends_at, m.status, m.source, m.lifecycle_key, 1, 1]; };
const DELIV = 'INSERT INTO message_deliveries(store_id,message_id,channel,delivered_at) VALUES(?,?,?,?)';
const READ = 'INSERT INTO message_reads(store_id,message_id,user_id,action,t) VALUES(?,?,?,?,?)';
const caught = async (p) => { try { await p; return null; } catch (e) { return e; } };
const kindOf = async (p) => dbErrorKind(await caught(p));

async function rules(c, label) {
  await c.run(MSG, msg());
  await c.run(DELIV, ['S1', 'm1', 'in_app', 11]);
  await c.run(READ, ['S1', 'm1', 'u1', 'read', 12]);
  await c.run(READ, ['S1', 'm1', 'u1', 'dismissed', 13]);
  for (const sql of ['UPDATE message_deliveries SET delivered_at=1', 'DELETE FROM message_deliveries', 'UPDATE message_reads SET t=1', 'DELETE FROM message_reads']) {
    assert.equal(await kindOf(c.run(sql)), 'trigger', `${label}: ${sql}`);
  }
  assert.equal((await c.run("UPDATE platform_messages SET status='cancelled', updated_at=2 WHERE id='m1'")).changes, 1, `${label}: a message is cancelled by an update`);
  assert.equal(await kindOf(c.run(DELIV, ['S1', 'm1', 'in_app', 14])), 'unique', `${label}: one delivery per store, message and channel`);
  assert.equal(await kindOf(c.run(READ, ['S1', 'm1', 'u1', 'read', 15])), 'unique', `${label}: one read per user`);
  for (const [what, o] of [['an unknown kind', { kind: 'spam' }], ['an unknown status', { status: 'sent' }], ['an end before the start', { ends_at: 10 }],
    ['a lifecycle message without its key', { source: 'lifecycle' }], ['an admin message with a lifecycle key', { lifecycle_key: 'S1:trial.3d:1' }]]) {
    assert.equal(await kindOf(c.run(MSG, msg({ id: 'mx', ...o }))), 'check', `${label}: ${what}`);
  }
  assert.equal((await c.run(MSG, msg({ id: 'mn', ends_at: null }))).changes, 1, `${label}: no end date`);
  await c.run(MSG, msg({ id: 'ml', source: 'lifecycle', lifecycle_key: 'S1:trial.3d:1', target: '{"stores":["S1"]}' }));
  assert.equal(await kindOf(c.run(MSG, msg({ id: 'ml2', source: 'lifecycle', lifecycle_key: 'S1:trial.3d:1' }))), 'unique', `${label}: one lifecycle message per key`);
  assert.equal(await kindOf(c.run(DELIV, ['S1', 'm1', 'sms', 14])), 'check', `${label}: in_app is the one channel`);
  assert.equal(await kindOf(c.run(READ, ['S1', 'm1', 'u2', 'liked', 15])), 'check', `${label}: read or dismissed`);
  assert.equal(await kindOf(c.run(READ, ['S1', 'nope', 'u1', 'read', 15])), 'foreign_key', `${label}: a read needs its message`);
  assert.equal(await kindOf(c.run(DELIV, ['S1', 'nope', 'in_app', 15])), 'foreign_key', `${label}: a delivery needs its message`);
}

test('SQLite (db.js): append-only deliveries and reads, the CHECKs, the keys', async () => {
  const db = await dbjs.open(':memory:');
  const c = clientOf(db);
  await c.run("INSERT INTO stores(id,name,created_at) VALUES('S1','محل',1)");
  await rules(c, 'SQLite');
});

test('PostgreSQL (0007): the same, as the owner', async () => {
  await withDb(async ({ client }) => { await rules(client({}, { allowContextFree: true }), 'PostgreSQL'); });
});

test('dhahab_app: the store\'s own deliveries and reads, no UPDATE or DELETE; messages read and updated, never deleted; the counts across stores', async () => {
  await withDb(async ({ client, sql }) => {
    await sql.unsafe(MSG.replace(/\?/g, (_, i) => `$${MSG.slice(0, i).split('?').length}`), msg());
    await sql`INSERT INTO message_deliveries (store_id, message_id, delivered_at) VALUES ('S2', 'm1', 5)`;
    await sql`INSERT INTO message_reads (store_id, message_id, user_id, action, t) VALUES ('S2', 'm1', 'u9', 'dismissed', 6)`;
    const ROLLBACK = new Error('rollback');
    await sql.begin(async (tx) => {
      await tx`SET LOCAL ROLE dhahab_app`;
      await tx`SELECT set_config('app.store_id', 'S1', true)`;
      await tx`INSERT INTO message_deliveries (store_id, message_id, delivered_at) VALUES ('S1', 'm1', 7)`;
      await tx`INSERT INTO message_reads (store_id, message_id, user_id, action, t) VALUES ('S1', 'm1', 'u1', 'read', 8)`;
      assert.deepEqual((await tx`SELECT store_id FROM message_deliveries ORDER BY store_id`).map((r) => r.store_id), ['S1'], 'its own deliveries only');
      assert.deepEqual((await tx`SELECT store_id FROM message_reads ORDER BY store_id`).map((r) => r.store_id), ['S1'], 'its own reads only');
      const sp = async (q) => { await tx`SAVEPOINT x`; const e = await caught(tx.unsafe(q)); await tx`ROLLBACK TO SAVEPOINT x`; return e?.code; };
      assert.equal(await sp("INSERT INTO message_reads (store_id, message_id, user_id, action, t) VALUES ('S2', 'm1', 'u1', 'read', 9)"), '42501', 'another store\'s read is refused');
      assert.equal(await sp('UPDATE message_reads SET t=1'), '42501', 'no UPDATE on reads');
      assert.equal(await sp('DELETE FROM message_deliveries'), '42501', 'no DELETE on deliveries');
      assert.equal(await sp('DELETE FROM platform_messages'), '42501', 'a message is never deleted');
      assert.equal((await tx`SELECT COUNT(*)::int n FROM platform_messages`)[0].n, 1, 'messages are readable');
      assert.equal((await tx`UPDATE platform_messages SET status='cancelled' WHERE id='m1'`).count, 1, 'and cancelled by an update');
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
    await sql`INSERT INTO message_deliveries (store_id, message_id, delivered_at) VALUES ('S1', 'm1', 7)`;
    await sql`INSERT INTO message_reads (store_id, message_id, user_id, action, t) VALUES ('S1', 'm1', 'u1', 'read', 8)`;
    const app = client({ connection: { role: APP } });
    await sql.begin(async (tx) => { // without a context, RLS shows no read (the adapter refuses to send it at all)
      await tx`SET LOCAL ROLE dhahab_app`;
      assert.equal((await tx`SELECT COUNT(*)::int n FROM message_reads`)[0].n, 0, 'without a context, no read');
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
    assert.match((await caught(app.all('SELECT * FROM message_reads')))?.message || '', /سياق المتجر مفقود/, 'and the adapter refuses it before sending');
    assert.deepEqual((await app.all('SELECT * FROM dhahab_msg_stats()')).map((r) => ({ ...r })), [{ message_id: 'm1', delivered: 2, readers: 1, dismissed: 1 }], 'the counts across both stores');
  });
});

test('EXPLAIN (PERF-1): the current messages by ix_pmsg_status, the counts by message by ix_msg_deliv_msg and ix_msg_reads_msg', async () => {
  await withDb(async ({ sql }) => {
    await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      const plan = async (q) => (await tx.unsafe(`EXPLAIN ${q}`)).map((r) => r['QUERY PLAN']).join('\n');
      assert.match(await plan("SELECT * FROM platform_messages WHERE status='active' AND starts_at<=100"), /ix_pmsg_status/);
      assert.match(await plan("SELECT COUNT(*) FROM message_deliveries WHERE message_id='m1'"), /ix_msg_deliv_msg/);
      assert.match(await plan("SELECT COUNT(*) FROM message_reads WHERE message_id='m1' AND action='read'"), /ix_msg_reads_msg/);
      assert.match(await plan("SELECT * FROM message_reads WHERE store_id='S1' AND message_id='m1'"), /message_reads_pkey/);
      throw new Error('rollback');
    }).catch((e) => { if (e.message !== 'rollback') throw e; });
  });
});

// P4-S.2: the domain of lib/domain/messages.ts on PostgreSQL as dhahab_app under RLS, through the adapter: the console (no store
// context: the list with its counts through dhahab_msg_stats and the live target count) and the store (its own context, under its lock)
test('P4-S.2 on PostgreSQL as dhahab_app: the console\'s list and counts, and a store\'s messages, read and dismissal under RLS', async () => {
  const { bindClient } = require('../lib/db/client-of.ts');
  const { withStore } = require('../lib/db/store-context.ts');
  const msgs = require('../lib/domain/messages.ts');
  const U = require('../users');
  await withDb(async ({ client, ha }) => {
    for (const s of ['S1', 'S2']) await withStore(s, () => U.mkUser(ha, s, 'مالك ' + s, 'owner', 'owner-pass-1'));
    const h = {}; bindClient(h, client({ connection: { role: APP } }));
    const now = Date.now();
    const m = await msgs.create(h, { title: 'صيانة', body: 'نص', kind: 'warning', target: { stores: ['S1'] }, publish: true }, 'admin', now);
    const p = await msgs.create(h, { title: 'عرض', body: 'نص', kind: 'promo', publish: true }, 'admin', now);
    assert.deepEqual(await msgs.targetCount(h, { stores: ['S1'] }, now), { matched: 1, stores: 2 });
    const r1 = await withStore('S1', () => msgs.storeMessages(h, 'S1', 'u1', now));
    assert.deepEqual(new Set(r1.messages.map((x) => x.id)), new Set([m.id, p.id]));
    const r2 = await withStore('S2', () => msgs.storeMessages(h, 'S2', 'u2', now));
    assert.deepEqual(r2.messages.map((x) => x.id), [p.id], 'S2 is not targeted by the first');
    assert.equal((await withStore('S1', () => msgs.markRead(h, 'S1', 'u1', [m.id, p.id], now))).marked, 2);
    await withStore('S2', () => msgs.dismiss(h, 'S2', 'u2', p.id, now));
    await assert.rejects(withStore('S2', () => msgs.dismiss(h, 'S2', 'u2', m.id, now)), (e) => e.code === 'NOT_FOUND', 'not delivered to S2');
    const list = await msgs.adminPage(h, null, now);
    const stat = (id) => list.messages.find((x) => x.id === id).stats;
    assert.deepEqual(stat(m.id), { targeted: 1, delivered: 1, read: 1, dismissed: 0 });
    assert.deepEqual(stat(p.id), { targeted: 2, delivered: 2, read: 2, dismissed: 1 });
  });
});
