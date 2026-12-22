// TEST-ONLY (M1.2b batch 2, PR E, decision 36): the worker side of the synchronous PostgreSQL bridge.
// The main thread (client.cjs) posts one request at a time on a MessagePort and blocks in Atomics.wait on `flag`;
// this worker runs the request through the PostgreSQL adapter (createPostgresClient), posts the reply with the
// request id, then sets the flag and notifies. Requests are served strictly in order (one queue), so a request
// that timed out on the main thread finishes before the next one starts; its late reply is discarded there by id.
//
// One postgres() pool with max 1 per handle (one connection, as node:sqlite has one per DatabaseSync). Every
// connection carries lock_timeout and statement_timeout as startup parameters (re-applied on every reconnect):
// two handles on one database can deadlock while the main thread is blocked, and the timeout turns that into a
// 55P03 error instead of a hang. At most `maxConnections` handles hold a connection; above that the least recently
// used handle that is NOT inside a transaction is disconnected and reconnects transparently on its next statement.
// Never imported by production code.
import { workerData } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { createPostgresClient } from '../../lib/db/adapters/postgres.ts';

const require = createRequire(import.meta.url);
const { rewriteExec, rewriteQuery, txState, schemaObjectsOf } = require('./rewrite.cjs');

const { port, flag, url, template, prefix, maxConnections, lockTimeoutMs, statementTimeoutMs } = workerData;
const known = schemaObjectsOf(readFileSync(fileURLToPath(new URL('../../db.js', import.meta.url)), 'utf8'));
const noop = () => {};
const APP = 'dhahab-test-bridge';

const admin = postgres(url, { max: 1, idle_timeout: 1, onnotice: noop, connection: { application_name: `${APP}-admin` } });

const handles = new Map(); // id -> { id, db, sql, client, inTx, used }
const databases = new Map(); // name -> { triggers: Map }
let nextHandle = 0;
let memSeq = 0;
let tick = 0;
const stats = { live: 0, peak: 0, evictions: 0, overCap: 0, opened: 0 };

const quoteIdent = (name) => `"${name.replace(/"/g, '""')}"`;

async function createDatabase(name, { fresh }) {
  if (fresh) {
    // A file that did not exist on disk is a new, empty SQLite database: drop what an earlier run left under that name.
    for (const h of handles.values()) if (h.db === name) await disconnect(h);
    await admin.unsafe(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
    databases.delete(name);
  }
  try {
    await admin.unsafe(`CREATE DATABASE ${quoteIdent(name)} TEMPLATE ${quoteIdent(template)}`);
  } catch (e) {
    if (e.code !== '42P04') throw e; // duplicate_database: the file database already exists (reopen)
  }
  if (!databases.has(name)) databases.set(name, { triggers: new Map() });
}

async function disconnect(h) {
  if (!h.sql) return;
  const sql = h.sql;
  h.sql = null;
  h.client = null;
  stats.live--;
  await sql.end({ timeout: 5 });
}

async function connect(h) {
  h.used = ++tick;
  if (h.sql) return;
  while (stats.live >= maxConnections) {
    let victim = null;
    for (const o of handles.values()) if (o !== h && o.sql && !o.inTx && (!victim || o.used < victim.used)) victim = o;
    if (!victim) { stats.overCap++; break; } // every connected handle is inside a transaction: never evict one of those
    await disconnect(victim);
    stats.evictions++;
  }
  h.sql = postgres(url, {
    database: h.db,
    max: 1,
    idle_timeout: 0,
    onnotice: noop,
    connection: { application_name: APP, lock_timeout: String(lockTimeoutMs), statement_timeout: String(statementTimeoutMs) },
  });
  h.client = createPostgresClient(h.sql, undefined, { allowContextFree: true }); // the bridge sets role and app.store_id itself (PR 4.9)
  h.who = null; // a new connection: role and store context are set again before its first statement
  stats.live++;
  if (stats.live > stats.peak) stats.peak = stats.live;
}

const handleOf = (id) => {
  const h = handles.get(id);
  if (!h) throw Object.assign(new Error('database is not open'), { code: 'ERR_INVALID_STATE' });
  return h;
};

// PR 4.9: the role and the store context of the statement, as session settings of the handle's one connection. The PostgreSQL roles
// of 0002: dhahab_app with app.store_id (empty without a context: RLS shows and accepts no store row), dhahab_definer for a
// registered cross-store path (what its SECURITY DEFINER function runs as), or the connecting role (the owner of the tables) for the
// tests' own statements and db.js start-up work (the migrations connection on PostgreSQL). Remembered per handle and set again after
// any exec (BEGIN, COMMIT, ROLLBACK and SAVEPOINT can revert session settings) or error.
const ROLE = { app: 'dhahab_app', definer: 'dhahab_definer', owner: 'none' };
async function become(h, who) {
  if (!who) return;
  const role = ROLE[who.as];
  if (!role) throw new Error(`PostgreSQL test bridge: unknown role ${who.as}`);
  const store = who.as === 'app' ? String(who.store ?? '') : '';
  const key = `${role}\u0000${store}`;
  if (h.who === key) return;
  h.who = null;
  await h.sql.unsafe("SELECT set_config('role', $1, false), set_config('app.store_id', $2, false)", [role, store]);
  h.who = key;
}

async function track(h, text, job, who) {
  try {
    await become(h, who);
    const r = await job();
    h.inTx = txState(text, h.inTx, true);
    return r;
  } catch (e) {
    h.who = null;
    h.inTx = txState(text, h.inTx, false);
    throw e;
  }
}

const ops = {
  async open({ file, fresh }) {
    const name = file
      ? `${prefix}_f_${createHash('sha1').update(file).digest('hex')}`
      : `${prefix}_m_${process.pid}_${++memSeq}`;
    await createDatabase(name, { fresh: Boolean(file && fresh) });
    const h = { id: ++nextHandle, db: name, sql: null, client: null, inTx: false, used: 0, who: null };
    handles.set(h.id, h);
    stats.opened++;
    return { handle: h.id, database: name };
  },
  async close({ h }) {
    const x = handleOf(h);
    handles.delete(h);
    await disconnect(x);
    return null;
  },
  async exec({ h, sql, who }) {
    const x = handleOf(h);
    const rw = rewriteExec(sql, { triggers: databases.get(x.db).triggers, known });
    if (rw.sql === null) return null;
    await connect(x);
    // transaction control needs no role, and a ROLLBACK must reach an aborted transaction (set_config would fail there with 25P02)
    const control = /^\s*(?:BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql);
    try {
      return await track(x, sql, () => x.client.exec(rw.sql).then(() => null), control ? undefined : who);
    } finally {
      x.who = null;
    }
  },
  async run({ h, sql, params, who }) {
    const x = handleOf(h);
    const text = rewriteQuery(sql);
    await connect(x);
    return track(x, sql, async () => ({ changes: (await x.client.run(text, params)).changes }), who);
  },
  async get({ h, sql, params, who }) {
    const x = handleOf(h);
    const text = rewriteQuery(sql);
    await connect(x);
    return track(x, sql, () => x.client.one(text, params), who);
  },
  async all({ h, sql, params, who }) {
    const x = handleOf(h);
    const text = rewriteQuery(sql);
    await connect(x);
    return track(x, sql, () => x.client.all(text, params), who);
  },
  async state({ h }) {
    const x = handleOf(h);
    return { connected: Boolean(x.sql), inTx: x.inTx, database: x.db };
  },
  async stats() {
    return { ...stats };
  },
};

/** An error as a plain object: name, message, stack, primitive own properties (code = SQLSTATE...), cause. */
function serialize(e, depth = 0) {
  if (!e || typeof e !== 'object') return { name: 'Error', message: String(e) };
  const o = { name: e.name, message: e.message, stack: e.stack, props: {} };
  for (const k of Object.keys(e)) {
    const v = e[k];
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) o.props[k] = v;
  }
  if (e.cause !== undefined && depth < 3) o.cause = serialize(e.cause, depth + 1);
  return o;
}

let queue = Promise.resolve();
port.on('message', (req) => {
  queue = queue.then(async () => {
    let reply;
    try {
      const fn = ops[req.op];
      if (!fn) throw new Error(`PostgreSQL test bridge: unknown operation ${req.op}`);
      reply = { id: req.id, ok: await fn(req) };
    } catch (e) {
      reply = { id: req.id, err: serialize(e) };
    }
    const counters = { live: stats.live, peak: stats.peak, evictions: stats.evictions, overCap: stats.overCap };
    try {
      port.postMessage({ ...reply, ...counters });
    } catch (e) {
      port.postMessage({ id: req.id, err: serialize(e), ...counters });
    }
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  });
});
