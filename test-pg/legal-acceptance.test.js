'use strict';
// Behavioural tests of the legal documents and their acceptance by a store (lib/domain/legal.ts), asked for by the coordinator's review
// of M1.4.3 (docs/migration-plan.md, M1.4). Five mutations of legal.ts survived the 412 and the golden snapshots, on the moved file
// and on legal.js of main alike: gaps that were there before the move. Each test below kills one of them:
//  1. the documents a new store must accept are terms AND privacy (SIGNUP_KINDS), each as soon as it is published;
//  2. render fills in the platform settings that are numbers or text, and leaves {name} as it is for a value that is an object
//     (expiry_notice_days is an array) and for an unknown name, so a wrong variable shows in the preview;
//  3. pendingFor asks for a sign-up document the store never accepted, even when it does not require re-acceptance, and for a new
//     version only when that version requires re-acceptance;
//  4. current() is the newest PUBLISHED version of a kind (not the oldest, not a draft);
//  5. record() keeps every field it is given, the ip included, on the store it is given.
// The same assertions run on SQLite (db.js, in memory) and on PostgreSQL 16 (the migrated baseline, the application's adapter, in
// the store's context where the table is a store table), because current() and pendingFor() are SQL that orders and aggregates.
// Needs DATABASE_URL for the PostgreSQL half (npm run test:pg). Separate from `npm test` (the 412 stay untouched).
if (!process.env.DATABASE_URL) {
  console.error('test:pg needs DATABASE_URL, e.g. DATABASE_URL=postgres://postgres@localhost:5432/postgres npm run test:pg');
  process.exit(1);
}
const { test } = require('node:test');
const assert = require('node:assert/strict');
const dbjs = require('../db.js');
const L = require('../lib/domain/legal.ts');
const { withStore } = require('../lib/db/store-context.ts');
const { withDb } = require('./lib/ops-pg.js');

const T0 = Date.UTC(2026, 0, 15, 9, 0, 0);
let seq = 0;

/** SQLite: a fresh in-memory database through db.js (which seeds the refund policy). */
async function sqliteEnv(fn) {
  const db = await dbjs.open(':memory:');
  for (const s of ['S1', 'S2']) db.prepare('INSERT INTO stores(id,name,created_at) VALUES(?,?,?)').run(s, 'محل ' + s, 1);
  await fn({
    h: db,
    doc: async (d) => db.prepare('INSERT INTO legal_documents(id,kind,version,title,body,status,requires_reacceptance,published_at,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(d.id, d.kind, d.version, d.title, d.body, d.status, d.req, d.published_at, 'admin', d.created_at),
    accepted: async (store) => db.prepare('SELECT store_id,user_id,kind,version,accepted_at,ip FROM legal_acceptances WHERE store_id=? ORDER BY id').all(store).map((r) => ({ ...r })),
  });
}
/** PostgreSQL: a fresh migrated database (test-pg/lib/ops-pg.js withDb), production calls through the application's adapter. */
async function pgEnv(fn) {
  await withDb(async ({ ha, sql }) => fn({
    h: ha,
    doc: async (d) => sql`INSERT INTO legal_documents (id, kind, version, title, body, status, requires_reacceptance, published_at, created_by, created_at)
      VALUES (${d.id}, ${d.kind}, ${d.version}, ${d.title}, ${d.body}, ${d.status}, ${d.req}, ${d.published_at}, 'admin', ${d.created_at})`,
    accepted: async (store) => (await sql`SELECT store_id, user_id, kind, version, accepted_at, ip FROM legal_acceptances WHERE store_id = ${store} ORDER BY id`)
      .map((r) => ({ ...r, version: Number(r.version), accepted_at: Number(r.accepted_at) })),
  }));
}
const ENVS = [['SQLite', sqliteEnv], ['PostgreSQL', pgEnv]];

const doc = (kind, version, { status = 'published', req = 0, body = 'نص', at = T0 + version * 1000 } = {}) =>
  ({ id: `doc-${kind}-${version}-${++seq}`, kind, version, title: L.KIND_LABEL[kind] || kind, body, status, req, published_at: status === 'published' ? at : null, created_at: at });
const kindsOf = (docs) => docs.map((d) => d.kind);
const pending = (h, store) => withStore(store, () => L.pendingFor(h, store));
const record = (h, store, userId, docs, ip, now) => withStore(store, () => L.record(h, store, userId, docs, ip, now));

for (const [name, env] of ENVS) {
  test(`${name}: the sign-up documents are terms and privacy, each as soon as it is published`, async () => {
    await env(async ({ h, doc: put }) => {
      assert.deepEqual(L.SIGNUP_KINDS, ['terms', 'privacy']);
      assert.deepEqual(kindsOf(await L.signupDocs(h)), [], 'nothing published: nothing to accept (the refund policy is not a sign-up document)');
      await put(doc('privacy', 1));
      assert.deepEqual(kindsOf(await L.signupDocs(h)), ['privacy'], 'privacy alone, once published');
      await put(doc('terms', 1));
      assert.deepEqual(kindsOf(await L.signupDocs(h)), ['terms', 'privacy']);
      await put(doc('refund', 2));
      assert.deepEqual(kindsOf(await L.signupDocs(h)), ['terms', 'privacy'], 'refund never joins them');
    });
  });

  test(`${name}: render fills in numbers and text, and leaves an object value and an unknown name as {name}`, async () => {
    await env(async ({ h }) => {
      const d = { body: 'تجربة {trial_days} يوماً · {currency} · تنبيه {expiry_notice_days} · {no_such_setting} · {last_updated}', published_at: T0, created_at: T0 - 864e5 };
      assert.equal(await L.render(h, d), 'تجربة 14 يوماً · IQD · تنبيه {expiry_notice_days} · {no_such_setting} · 2026-01-15');
      assert.equal(await L.render(h, { body: '{last_updated}', published_at: null, created_at: T0 - 864e5 }), '2026-01-14', 'a draft shows its creation date');
    });
  });

  test(`${name}: pendingFor asks for a sign-up document never accepted, and for a new version only if it requires re-acceptance`, async () => {
    await env(async ({ h, doc: put }) => {
      await put(doc('terms', 1)); // requires_reacceptance 0
      assert.deepEqual((await pending(h, 'S1')).map((d) => [d.kind, d.version]), [['terms', 1]], 'never accepted: asked for, though it does not require re-acceptance');
      await record(h, 'S1', 'u1', [{ kind: 'terms', version: 1 }], null, T0);
      assert.deepEqual(await pending(h, 'S1'), [], 'accepted: no longer asked for');
      assert.deepEqual((await pending(h, 'S2')).map((d) => d.kind), ['terms'], "another store's acceptance does not count");
      await put(doc('terms', 2)); // a new version without re-acceptance
      assert.deepEqual(await pending(h, 'S1'), [], 'a new version that does not require re-acceptance is not asked for');
      await put(doc('terms', 3, { req: 1 }));
      assert.deepEqual((await pending(h, 'S1')).map((d) => [d.kind, d.version]), [['terms', 3]], 'a version that requires re-acceptance is');
      await record(h, 'S1', 'u1', [{ kind: 'terms', version: 3 }], null, T0 + 1);
      assert.deepEqual(await pending(h, 'S1'), [], 'and accepting it ends that');
      const [p] = await pending(h, 'S2');
      assert.equal(p.version, 3, 'the view is of the current version');
      assert.equal(p.requires_reacceptance, true);
    });
  });

  test(`${name}: current() is the newest published version of a kind, never a draft`, async () => {
    await env(async ({ h, doc: put }) => {
      assert.equal(await L.current(h, 'privacy'), null, 'none published');
      await put(doc('privacy', 1));
      await put(doc('privacy', 2));
      await put(doc('privacy', 3, { status: 'draft' }));
      await put(doc('privacy', 4, { status: 'archived' }));
      const c = await L.current(h, 'privacy');
      assert.equal(Number(c.version), 2, 'the newest published, not the oldest, the draft or the archived');
      assert.equal(c.kind, 'privacy');
    });
  });

  test(`${name}: record() keeps every field it is given, the ip included, on the store it is given`, async () => {
    await env(async ({ h, doc: put, accepted }) => {
      await put(doc('terms', 1));
      await put(doc('privacy', 1));
      await record(h, 'S1', 'u-owner', [{ kind: 'terms', version: 1 }, { kind: 'privacy', version: 1 }], '203.0.113.7', T0 + 42);
      await record(h, 'S1', null, [{ kind: 'terms', version: 1 }], null, T0 + 43);
      assert.deepEqual(await accepted('S1'), [
        { store_id: 'S1', user_id: 'u-owner', kind: 'terms', version: 1, accepted_at: T0 + 42, ip: '203.0.113.7' },
        { store_id: 'S1', user_id: 'u-owner', kind: 'privacy', version: 1, accepted_at: T0 + 42, ip: '203.0.113.7' },
        { store_id: 'S1', user_id: null, kind: 'terms', version: 1, accepted_at: T0 + 43, ip: null },
      ]);
      assert.deepEqual(await accepted('S2'), [], 'nothing on another store');
    });
  });
}
