'use strict';
// TEST-ONLY (M1.2b batch 2, PR E, decision 36): the main-thread side of the synchronous PostgreSQL bridge.
// createBridge() returns DatabaseSync / StatementSync classes with the part of the node:sqlite API that the code and
// the tests use (prepare().run/get/all/iterate, exec, close, open, isOpen, location). Each call posts one request to the
// worker (worker.mjs) and blocks in Atomics.wait until the reply with the same request id arrives; a reply with another
// id is a late reply to a request that already timed out, and it is discarded. Never imported by production code.
const fs = require('node:fs');
const path = require('node:path');
const { Worker, MessageChannel, receiveMessageOnPort } = require('node:worker_threads');

const WORKER = path.join(__dirname, 'worker.mjs');
const INTERNAL = Symbol('bridge-internal');
const CTORS = { TypeError, RangeError, SyntaxError, ReferenceError };

const invalidState = (message) => Object.assign(new Error(message), { code: 'ERR_INVALID_STATE' });
const unsupported = (what) =>
  Object.assign(new Error(`${what} is not supported by the PostgreSQL test bridge`), { code: 'ERR_BRIDGE_UNSUPPORTED' });

/** Rebuilds a worker error on this thread: same class for built-in errors, same name/code/props/cause, both stacks. */
function revive(o, callerStack) {
  const Ctor = CTORS[o.name] || Error;
  const e = new Ctor(o.message);
  if (e.name !== o.name) Object.defineProperty(e, 'name', { value: o.name, writable: true, configurable: true, enumerable: false });
  Object.assign(e, o.props);
  if (o.cause) e.cause = revive(o.cause, null);
  const head = o.stack || `${o.name}: ${o.message}`;
  e.stack = callerStack ? `${head}\n    --- PostgreSQL test bridge, called from ---\n${callerStack}` : head;
  return e;
}

/** Rows as node:sqlite returns them: objects without a prototype. */
const nullProto = (row) => (row && typeof row === 'object' ? Object.assign(Object.create(null), row) : row);

function createBridge(options = {}) {
  const opts = {
    url: options.url,
    template: options.template,
    prefix: options.prefix,
    maxConnections: options.maxConnections ?? 12,
    lockTimeoutMs: options.lockTimeoutMs ?? 5000,
    statementTimeoutMs: options.statementTimeoutMs ?? 30000,
  };
  // PR 4.9: who runs each statement (`{ as: 'app', store } | { as: 'definer' } | { as: 'owner' }`), decided on this thread where the
  // store context and the caller are known (test-pg/preload.cjs). Without it every statement runs as the connecting role, as before.
  const whoOf = options.whoOf;
  let requestTimeoutMs = options.requestTimeoutMs ?? opts.statementTimeoutMs + 10000;
  const stats = { calls: 0, handles: 0, peak: 0, live: 0, evictions: 0, overCap: 0, discarded: 0, asApp: 0, asDefiner: 0, asOwner: 0 };
  const AS = { app: 'asApp', definer: 'asDefiner', owner: 'asOwner' };
  let worker = null;
  let port = null;
  let flag = null;
  let seq = 0;

  function start() {
    for (const k of ['url', 'template', 'prefix']) {
      if (!opts[k]) throw new Error(`PostgreSQL test bridge: ${k} is not set (run through npm run test:on-pg)`);
    }
    flag = new Int32Array(new SharedArrayBuffer(4));
    const ch = new MessageChannel();
    port = ch.port1;
    worker = new Worker(WORKER, { workerData: { ...opts, port: ch.port2, flag }, transferList: [ch.port2] });
    worker.unref();
    port.unref();
  }

  function call(op, payload = {}) {
    if (!worker) start();
    if (payload.who && AS[payload.who.as]) stats[AS[payload.who.as]]++; // PR 4.9: statements by role, for the run's verdict
    const id = ++seq;
    stats.calls++;
    Atomics.store(flag, 0, 0);
    try {
      port.postMessage({ ...payload, id, op });
    } catch (e) {
      if (e && e.name === 'DataCloneError') {
        throw Object.assign(new TypeError(`Provided value cannot be bound to a PostgreSQL parameter: ${e.message}`), { code: 'ERR_INVALID_ARG_TYPE' });
      }
      throw e;
    }
    const deadline = Date.now() + requestTimeoutMs;
    for (;;) {
      let m;
      while ((m = receiveMessageOnPort(port))) {
        const r = m.message;
        stats.live = r.live;
        stats.evictions = r.evictions;
        stats.overCap = r.overCap;
        if (r.peak > stats.peak) stats.peak = r.peak;
        if (r.id !== id) { stats.discarded++; continue; } // late reply to a request that timed out
        if (r.err) throw revive(r.err, new Error().stack.split('\n').slice(2).join('\n'));
        return r.ok;
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        throw Object.assign(new Error(`PostgreSQL test bridge: no reply to ${op} within ${requestTimeoutMs} ms`), { code: 'ERR_BRIDGE_TIMEOUT' });
      }
      Atomics.wait(flag, 0, 0, left);
      Atomics.store(flag, 0, 0);
    }
  }

  class StatementSync {
    #db;
    #sql;
    constructor(token, db, sql) {
      if (token !== INTERNAL) throw new TypeError('Illegal constructor');
      this.#db = db;
      this.#sql = sql;
    }
    run(...params) {
      const r = call('run', { h: this.#db[INTERNAL](), sql: this.#sql, params, who: whoOf?.() });
      // The SQLite adapter copies lastInsertRowid eagerly (runOn), so it must be readable; PostgreSQL has none.
      return { changes: r.changes, lastInsertRowid: undefined };
    }
    get(...params) {
      return nullProto(call('get', { h: this.#db[INTERNAL](), sql: this.#sql, params, who: whoOf?.() }) ?? undefined);
    }
    all(...params) {
      return call('all', { h: this.#db[INTERNAL](), sql: this.#sql, params, who: whoOf?.() }).map(nullProto);
    }
    iterate(...params) {
      return this.all(...params)[Symbol.iterator]();
    }
    get sourceSQL() {
      return this.#sql;
    }
    columns() { throw unsupported('StatementSync.columns()'); }
    setReadBigInts() { throw unsupported('StatementSync.setReadBigInts()'); }
    setAllowBareNamedParameters() { throw unsupported('StatementSync.setAllowBareNamedParameters()'); }
  }

  class DatabaseSync {
    #location;
    #file;
    #handle = null;
    constructor(location, options = {}) {
      if (typeof location !== 'string') {
        throw Object.assign(new TypeError('The "path" argument must be a string.'), { code: 'ERR_INVALID_ARG_TYPE' });
      }
      this.#location = location;
      this.#file = location === ':memory:' || location === '' ? null : path.resolve(location);
      if (!options || options.open !== false) this.open();
    }
    [INTERNAL]() {
      if (this.#handle === null) throw invalidState('database is not open');
      return this.#handle;
    }
    open() {
      if (this.#handle !== null) throw invalidState('database is already open');
      let fresh = false;
      if (this.#file) {
        fresh = !fs.existsSync(this.#file);
        fs.closeSync(fs.openSync(this.#file, 'a')); // the file exists on disk, as with SQLite (it stays empty)
      }
      this.#handle = call('open', { file: this.#file, fresh }).handle;
      stats.handles++;
    }
    get isOpen() {
      return this.#handle !== null;
    }
    location() {
      return this.#file;
    }
    close() {
      const h = this[INTERNAL]();
      this.#handle = null;
      call('close', { h });
    }
    prepare(sql) {
      this[INTERNAL]();
      if (typeof sql !== 'string') throw Object.assign(new TypeError('The "sql" argument must be a string.'), { code: 'ERR_INVALID_ARG_TYPE' });
      return new StatementSync(INTERNAL, this, sql);
    }
    exec(sql) {
      const h = this[INTERNAL]();
      if (typeof sql !== 'string') throw Object.assign(new TypeError('The "sql" argument must be a string.'), { code: 'ERR_INVALID_ARG_TYPE' });
      call('exec', { h, sql, who: whoOf?.() });
    }
    /** Bridge-only diagnostics (tests of the bridge): { connected, inTx, database }. */
    bridgeState() {
      return call('state', { h: this[INTERNAL]() });
    }
    function() { throw unsupported('DatabaseSync.function()'); }
    aggregate() { throw unsupported('DatabaseSync.aggregate()'); }
    createSession() { throw unsupported('DatabaseSync.createSession()'); }
    applyChangeset() { throw unsupported('DatabaseSync.applyChangeset()'); }
    enableLoadExtension() { throw unsupported('DatabaseSync.enableLoadExtension()'); }
    loadExtension() { throw unsupported('DatabaseSync.loadExtension()'); }
  }
  Object.defineProperty(DatabaseSync, 'isPostgresBridge', { value: true });

  return {
    DatabaseSync,
    StatementSync,
    /** Counters of this process: calls, handles opened, live and peak connections, late replies discarded. */
    stats: () => ({ ...stats }),
    /** Worker-side counters (evictions, overCap...), fetched synchronously. */
    workerStats: () => call('stats'),
    started: () => worker !== null,
    /** How long a call waits for its reply before it throws ERR_BRIDGE_TIMEOUT (tests of the bridge). */
    setRequestTimeout: (ms) => { requestTimeoutMs = ms; },
    terminate: () => (worker ? worker.terminate() : Promise.resolve()),
  };
}

module.exports = { createBridge };
