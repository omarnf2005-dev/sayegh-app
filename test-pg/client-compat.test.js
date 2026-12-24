'use strict';
// M3.0 (docs/migration-plan.md «المرحلة M3»): the new interface's client layer (web/src/client/) shares the old one's storage, because
// both run side by side in M3. The same localStorage key (dhahab_client_v1), the same state object with the same defaults, the same
// outbox shape ({ op_id, type, payload, t, sid }), and /sync/push as core.js calls it. Proved both ways against the real server and the
// real old interface in jsdom: an operation the old app queued offline is sent by the new client, and one the new client queued is sent
// by the old app. And: every change re-reads storage first, so what the other app wrote meanwhile is kept; another store's operations
// are never sent; results move invoices and rejections as core.js does; fields the new client does not know survive its writes.
// No database server is needed (SQLite in memory): run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { JSDOM } = require('jsdom');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const C = require('../web/src/client/index.ts');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await wait(50); } return false; };
const memStorage = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), _m: m }; };

let db, dir, srv, base;
const doms = [];
async function oldApp(seed) {
  const dom = await JSDOM.fromURL(base + '/', {
    runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) { w.fetch = (u, o) => fetch(new URL(u, base + '/'), o); if (seed) w.localStorage.setItem(C.KEY, seed); },
  });
  doms.push(dom);
  await wait(200);
  return dom;
}
const ev = (dom, s) => dom.window.eval(s);
const nodeFetch = (u, o) => fetch(u, o);
const stateOf = async (token) => (await fetch(base + '/state', { headers: { authorization: 'Bearer ' + token } })).json();

let saved; // the old app's storage after registering and logging in
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'client-compat-'));
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { archiveDir: path.join(dir, 'archives'), uploadDir: path.join(dir, 'uploads'), webDir: path.join(dir, 'no-build') }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  const dom = await oldApp();
  ev(dom, "AX_.tab='reg';render()");
  ev(dom, "document.querySelector('#rs').value='متجر الطبقة';document.querySelector('#rn').value='المالك';document.querySelector('#rp').value='owner-pass-1';document.querySelector('#rp2').value='owner-pass-1'");
  await ev(dom, 'registerSubmit()');
  assert.ok(await until(() => ev(dom, '!!(D.auth&&D.auth.token)')), 'the old app logged in');
  await until(() => ev(dom, '!syncing'));
  saved = dom.window.localStorage.getItem(C.KEY);
  dom.window.close();
});
after(async () => {
  for (const d of doms) d.window.close();
  await new Promise((r) => srv.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the same key and the same defaults as core.js; corrupt or absent storage gives the defaults', async () => {
  assert.equal(C.KEY, 'dhahab_client_v1');
  const dom = await oldApp();
  const oldD = JSON.parse(ev(dom, 'JSON.stringify(D)')), mine = C.defaults();
  assert.equal(typeof oldD.dev, 'string'); assert.equal(typeof mine.dev, 'string');
  delete oldD.dev; delete mine.dev;
  assert.deepEqual(mine, oldD, 'every default field and value is the one core.js starts with');
  dom.window.close();
  for (const raw of [null, '', '{', 'null', '7', '"x"']) {
    const s = C.load(memStorage(raw === null ? {} : { [C.KEY]: raw }));
    assert.deepEqual(s.outbox, []); assert.equal(s.auth, null); assert.equal(typeof s.dev, 'string');
  }
});

test('old → new: an operation the old app queued offline is sent by the new client, and leaves both storages empty of it', async () => {
  const dom = await oldApp(saved);
  ev(dom, 'sim=true');
  ev(dom, "enq('price.set',{prices:{18:101000,21:121000,24:141000}},'سعر')");
  const w = dom.window, storage = { getItem: (k) => w.localStorage.getItem(k), setItem: (k, v) => w.localStorage.setItem(k, v) };
  const queued = C.load(storage).outbox;
  assert.equal(queued.length, 1);
  assert.deepEqual(Object.keys(queued[0]).sort(), ['op_id', 'payload', 't', 'type', 'sid'].sort());
  const api = C.createApi(nodeFetch, () => C.load(storage).auth.token, base);
  const r = await C.pushAll(storage, api);
  assert.deepEqual(r, { sent: 1, applied: 1, rejected: [] });
  const after = C.load(storage);
  assert.deepEqual(after.outbox, []);
  assert.equal(after.sl[0].status, 'applied');
  assert.equal((await stateOf(after.auth.token)).prices['21'], 121000, 'the server applied it');
  dom.window.close();
});

test('new → old: an operation the new client queued is sent by the old app when it opens', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  const op = C.enqueue(storage, 'price.set', { prices: { 18: 102000, 21: 122000, 24: 142000 } }, 'تحديث سعر', '21: 122,000');
  const s = C.load(storage);
  assert.equal(op.sid, s.auth.store_id, 'the operation carries its store');
  assert.equal(s.outbox.length, 1);
  assert.deepEqual(s.auL[0], { t: op.t, type: 'تحديث سعر', user: 'المالك', det: '21: 122,000' });
  const dom = await oldApp(storage.getItem(C.KEY));
  assert.ok(await until(() => ev(dom, 'D.outbox.length===0&&!syncing')), 'the old app sent it on start');
  const token = JSON.parse(dom.window.localStorage.getItem(C.KEY)).auth.token;
  assert.equal((await stateOf(token)).prices['21'], 122000);
  dom.window.close();
});

test('another store’s operations stay parked; without a session nothing is sent', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  const store = C.load(storage).auth.store_id;
  C.update(storage, (s) => { s.outbox.push({ op_id: C.uid(), type: 'price.set', payload: {}, t: 1, sid: 'other-store' }); });
  C.enqueue(storage, 'price.set', { prices: { 18: 103000, 21: 123000, 24: 143000 } });
  const s = C.load(storage);
  assert.deepEqual(C.mine(s).map((o) => o.sid), [store]);
  assert.deepEqual(C.parked(s).map((o) => o.sid), ['other-store']);
  const calls = [];
  const api = async (m, p, b) => { calls.push(b.ops.map((o) => o.sid)); return { body: { results: b.ops.map(() => ({ status: 'applied' })) }, next: null }; };
  assert.deepEqual(await C.pushAll(storage, api), { sent: 1, applied: 1, rejected: [] });
  assert.deepEqual(calls, [[store]]);
  assert.deepEqual(C.load(storage).outbox.map((o) => o.sid), ['other-store']);
  C.update(storage, (st) => { st.auth = null; });
  assert.deepEqual(C.mine(C.load(storage)), []);
  assert.deepEqual(await C.pushAll(storage, async () => { throw new Error('no call'); }), { sent: 0, applied: 0, rejected: [] });
});

test('what the other app writes while a push is on its way is kept: storage is read again before each write', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  C.enqueue(storage, 'price.set', { prices: { 18: 1, 21: 1, 24: 1 } });
  let late = null;
  const api = async (m, p, b) => {
    if (!late) { // the old app, in another tab, queues an operation and saves its own field meanwhile
      const raw = JSON.parse(storage.getItem(C.KEY));
      late = { op_id: C.uid(), type: 'wage.set', payload: { origin: 'تركي', k: 21, fee: 5000 }, t: 2, sid: raw.auth.store_id };
      raw.outbox.push(late); raw.brSel = 'branch-2';
      storage.setItem(C.KEY, JSON.stringify(raw));
    }
    return { body: { results: b.ops.map(() => ({ status: 'applied' })) }, next: null };
  };
  const r = await C.pushAll(storage, api);
  assert.deepEqual(r, { sent: 2, applied: 2, rejected: [] }, 'the late operation is sent in the next batch, not lost');
  const s = C.load(storage);
  assert.deepEqual(s.outbox, []);
  assert.equal(s.brSel, 'branch-2', 'a field written meanwhile survives');
});

test('results as core.js handles them: applied moves its invoice with its number, rejected leaves the queue for rej, batches of 50', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  const ops = Array.from({ length: 52 }, () => C.enqueue(storage, 'sale', {}));
  C.update(storage, (s) => { s.invL = [{ op_id: ops[0].op_id, no: null }, { op_id: ops[1].op_id, no: null }]; s.invS = []; s.rej = []; s.sl = []; s.custom = { keep: 1 }; });
  const sizes = [];
  const api = async (m, p, b) => {
    assert.equal(p, '/sync/push'); assert.equal(m, 'POST');
    assert.equal(b.device, C.load(storage).dev);
    sizes.push(b.ops.length);
    return { body: { results: b.ops.map((o) => (o.op_id === ops[1].op_id ? { status: 'rejected', message: 'مرفوض', code: 'X' } : { status: 'applied', invoice_no: 'S-' + o.op_id.slice(0, 4) })) }, next: null };
  };
  const r = await C.pushAll(storage, api, (t) => (t === 'sale' ? 'بيع' : t));
  assert.deepEqual(sizes, [50, 2]);
  assert.equal(r.sent, 52); assert.equal(r.applied, 51); assert.deepEqual(r.rejected, [{ status: 'rejected', message: 'مرفوض', code: 'X' }]);
  const s = C.load(storage);
  assert.deepEqual(s.outbox, []);
  assert.deepEqual(s.invL, []);
  assert.deepEqual(s.invS, [{ op_id: ops[0].op_id, no: 'S-' + ops[0].op_id.slice(0, 4) }]);
  assert.equal(s.rej.length, 1); assert.equal(s.rej[0].type, 'بيع'); assert.equal(s.rej[0].msg, 'مرفوض');
  assert.equal(s.sl.length, 52); assert.equal(s.sl[0].type, 'بيع');
  assert.deepEqual(s.custom, { keep: 1 }, 'a field the new client does not know survives');
  C.update(storage, (st) => { st.sl = Array.from({ length: 99 }, () => ({})); });
  C.enqueue(storage, 'sale', {}); C.enqueue(storage, 'sale', {});
  await C.pushAll(storage, async (m, p, b) => ({ body: { results: b.ops.map(() => ({ status: 'applied' })) }, next: null }));
  assert.equal(C.load(storage).sl.length, 100, 'the sync log keeps the last 100, as core.js');
});

test('a reply whose results do not match the batch changes nothing; a network error leaves the queue as it was', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  C.enqueue(storage, 'sale', {}); C.enqueue(storage, 'sale', {});
  const before = storage.getItem(C.KEY);
  await assert.rejects(C.pushAll(storage, async () => ({ body: { results: [{ status: 'applied' }] }, next: null })), /لا يطابق/);
  assert.equal(storage.getItem(C.KEY), before);
  await assert.rejects(C.pushAll(storage, async () => { throw new C.ApiError('net', 0, '', true); }), (e) => e.net === true);
  assert.equal(storage.getItem(C.KEY), before);
});

test('createApi: the session token, JSON, x-next-cursor, the server error as status/code/message, and the network as net', async () => {
  const token = C.load(memStorage({ [C.KEY]: saved })).auth.token;
  const api = C.createApi(nodeFetch, () => token, base);
  const ok = await api('GET', '/users');
  assert.ok(Array.isArray(ok.body.users));
  assert.equal(ok.next, null);
  const anon = C.createApi(nodeFetch, () => null, base);
  await assert.rejects(anon('GET', '/users'), (e) => e instanceof C.ApiError && e.status === 401 && e.code === 'AUTH' && !e.net && typeof e.message === 'string' && e.message.length > 0);
  await assert.rejects(api('POST', '/sync/push', { ops: 'x' }), (e) => e.status === 400 && e.code === 'INVALID' && e.message === 'ops مطلوبة (حتى 200)');
  const down = C.createApi(async () => { throw new TypeError('fetch failed'); }, () => token, base);
  await assert.rejects(down('GET', '/users'), (e) => e.net === true && e.status === 0);
  const seen = [];
  const paged = C.createApi(async (u, o) => { seen.push([u, o]); return { ok: true, status: 200, headers: { get: (k) => (k === 'x-next-cursor' ? 'abc' : null) }, json: async () => ({ x: 1 }) }; }, () => 't0', 'http://h');
  assert.deepEqual(await paged('POST', '/p', { a: 1 }), { body: { x: 1 }, next: 'abc' });
  assert.deepEqual(seen, [['http://h/p', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t0' }, body: '{"a":1}' }]]);
});

// M3.1.1: the new login writes into the shared storage exactly what finishLogin in core.js writes. Proved against the real old
// function in jsdom (its sync and render stubbed, since they are not part of what it writes), from the same seed, both into another
// store (the previous store's data is cleared, the queue is not, a queued operation with no store takes the device's store) and into
// the same store (nothing is cleared). And the list of cleared fields is the one in core.js, value for value.
test('applyLogin writes what finishLogin writes: into another store and into the same store', async () => {
  const seedOf = (sid) => JSON.stringify({
    ...C.defaults(), dev: 'dev-1', sid, lastStore: 'قديم', lastUser: 'قديم', expired: 1,
    items: [{ id: 'i1' }], prices: { 21: 1 }, invL: [{ op_id: 'x' }], sl: [{ t: 1 }], rej: [{ t: 1 }], cf: [{ t: 1 }], brSel: 'b1',
    outbox: [{ op_id: 'o1', type: 'sale', payload: {}, t: 1, sid: '' }, { op_id: 'o2', type: 'sale', payload: {}, t: 2, sid: 'S-other' }],
    extra: { kept: true },
  });
  const r = { token: 'tok', user: { name: 'أحمد', role: 'owner' }, store_id: 'S-new', store_name: 'مجوهرات النور' };
  for (const sid of ['S-old', 'S-new', '']) {
    const dom = await oldApp(seedOf(sid));
    ev(dom, 'sync=async()=>{};render=()=>{}');
    await ev(dom, `finishLogin(${JSON.stringify(r)})`);
    const oldWrote = JSON.parse(dom.window.localStorage.getItem(C.KEY));
    const storage = memStorage({ [C.KEY]: seedOf(sid) });
    C.applyLogin(storage, r);
    assert.deepEqual(C.load(storage), oldWrote, 'the same state as finishLogin, from sid ' + JSON.stringify(sid));
  }
  // and the parts that matter, spelled out
  const s = memStorage({ [C.KEY]: seedOf('S-old') });
  C.applyLogin(s, r);
  const st = C.load(s);
  assert.deepEqual([st.sid, st.lastStore, st.lastUser, st.expired], ['S-new', 'مجوهرات النور', 'أحمد', 0]);
  assert.deepEqual(st.auth, { token: 'tok', user: { name: 'أحمد', role: 'owner' }, store_id: 'S-new' });
  assert.deepEqual([st.items, st.invL, st.brSel], [[], [], ''], 'the previous store\'s data is cleared');
  assert.deepEqual(st.outbox.map((o) => o.sid), ['S-old', 'S-other'], 'the queue stays; an operation with no store takes the device\'s store');
  assert.deepEqual(st.extra, { kept: true });
  const same = memStorage({ [C.KEY]: seedOf('S-new') });
  C.applyLogin(same, { ...r, store_name: undefined });
  assert.deepEqual([C.load(same).items, C.load(same).lastStore], [[{ id: 'i1' }], 'قديم'], 'same store: nothing cleared, and no store name keeps the last one');
});

test('the fields cleared on a store change are the ones in finishLogin, with the same values', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'core.js'), 'utf8');
  const body = src.slice(src.indexOf('async function finishLogin'));
  const m = body.match(/Object\.assign\(D,(\{[^}]*(?:\{\}[^}]*)*\})\)/);
  assert.ok(m, 'finishLogin clears with Object.assign(D,{...})');
  assert.deepEqual(C.storeData(), new Function('return ' + m[1])());
});

test('enqueue refuses an operation with no store and writes nothing', () => {
  const storage = memStorage();
  assert.throws(() => C.enqueue(storage, 'sale', {}), /لا متجر لهذه العملية/);
  assert.equal(storage.getItem(C.KEY), null, 'nothing was written');
  C.update(storage, (s) => { s.sid = 'S1'; });
  assert.equal(C.enqueue(storage, 'sale', {}).sid, 'S1', 'with a store on the device, as core.js');
});

// M3.2.0: pullState reads what refresh() in core.js reads and writes the same fields with the same values. Proved against the real
// refresh() in jsdom from the same stored state and the same server, for the owner (who also reads the audit log and the conflicts)
// and for a seller (who reads neither, so the stored audit log stays as it was). And syncAll is sync(): queue, then read, then the
// device log (auL) is cleared; a failed read writes nothing; and expire() is core.js's: no session, marked expired, queue kept.
async function richStore(token) {
  const storage = memStorage({ [C.KEY]: saved });
  const api = C.createApi(nodeFetch, () => token, base);
  const s0 = await stateOf(token), origin = (s0.origins[0] || {}).name || Object.keys(s0.wages)[0];
  C.enqueue(storage, 'price.set', { prices: { 18: 104000, 21: 124000, 24: 144000, 22: 131000 } });
  C.enqueue(storage, 'wage.set', { origin, k: 21, fee: 7000 });
  C.enqueue(storage, 'item.add', { item: { id: C.uid(), name: 'خاتم الطبقة', w: 4.2, k: 21, origin, stamped: true } });
  C.enqueue(storage, 'settings.set', { stamp_fee: 2500, aml_usd: 4000, usd_rate: 1310, scrap_pct: 92 });
  const r = await C.pushAll(storage, api);
  assert.equal(r.applied, 4, JSON.stringify(r));
}
test('pullState writes what refresh() writes: owner, then seller', async () => {
  const owner = JSON.parse(saved).auth;
  await richStore(owner.token);
  // the stored fields refresh() writes are stale on purpose, and the old app is kept from reading by itself (its reads fail until the
  // test allows them), so both sides
  // start from the same stale storage and only the call under test can bring them up to date
  const stale = (text) => { const x = JSON.parse(text); Object.assign(x, { items: [{ id: 'stale' }], wages: {}, prices: { 21: 1 }, pt: 1, ptk: {}, st: { name: 'قديم' }, orgs: [], am: [], cu: [], br: [], wa: [], myBr: 'x', totp: true, me: null, invS: [{ no: 'stale' }], invL: [{ op_id: 'stale' }], ph: [] }); return JSON.stringify(x); };
  const compare = async (seedText, what) => {
    const before = stale(seedText);
    const dom = await JSDOM.fromURL(base + '/', { runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) {
      w.__allow = false;
      w.fetch = (u, o) => (!w.__allow && !String(u).includes('/health') ? Promise.reject(new Error('offline')) : fetch(new URL(u, base + '/'), o));
      w.localStorage.setItem(C.KEY, before);
    } });
    doms.push(dom);
    await wait(200);
    await until(() => ev(dom, '!syncing'));
    assert.equal(JSON.parse(dom.window.localStorage.getItem(C.KEY)).prices['21'], 1, 'the old app did not refresh by itself');
    dom.window.__allow = true;
    await ev(dom, 'refresh()');
    const oldWrote = JSON.parse(dom.window.localStorage.getItem(C.KEY));
    const storage = memStorage({ [C.KEY]: before });
    await C.pullState(storage, C.createApi(nodeFetch, () => C.load(storage).auth.token, base));
    assert.deepEqual(C.load(storage), oldWrote, what);
    dom.window.close();
    return oldWrote;
  };
  const os = JSON.parse(saved); os.cf = [{ t: 9, mark: 'stale' }]; os._n_cf = 'stale';
  const o = await compare(JSON.stringify(os), 'owner');
  assert.equal(o.prices['21'], 124000); assert.equal(o.st.stamp_fee, 2500); assert.ok(o.items.some((i) => i.name === 'خاتم الطبقة'));
  assert.equal(o.readSid, owner.store_id, 'both mark the read with its store (hasRead)');
  assert.ok(o.au.length > 0, 'the owner reads the audit log'); assert.deepEqual([o.cf, o._n_cf], [[], null], 'and the conflicts');
  // a seller: no audit log, no conflicts
  await fetch(base + '/users', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + owner.token }, body: JSON.stringify({ name: 'بائع الطبقة', role: 'seller', password: 'seller-pass-1' }) });
  const lr = await (await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_id: owner.store_id, name: 'بائع الطبقة', password: 'seller-pass-1' }) })).json();
  const seed = JSON.parse(saved); seed.auth = { token: lr.token, user: lr.user, store_id: lr.store_id }; seed.au = [{ t: 1, mark: 'kept' }]; seed.cf = [{ t: 2, mark: 'kept' }];
  const sl = await compare(JSON.stringify(seed), 'seller');
  assert.deepEqual([sl.au, sl.cf], [[{ t: 1, mark: 'kept' }], [{ t: 2, mark: 'kept' }]], 'a seller reads neither');
});

test('pullState writes nothing when a read fails; with no session it reads nothing', async () => {
  const storage = memStorage({ [C.KEY]: saved }), before = storage.getItem(C.KEY), seen = [];
  const real = C.createApi(nodeFetch, () => C.load(storage).auth.token, base);
  const failing = async (m, p, b) => { seen.push(p); if (p.startsWith('/audit')) throw new C.ApiError('net', 0, '', true); return real(m, p, b); };
  await assert.rejects(C.pullState(storage, failing), (e) => e.net === true);
  assert.equal(storage.getItem(C.KEY), before, 'nothing was written');
  assert.deepEqual(seen, ['/state', '/invoices', '/prices/history?days=30', '/audit?limit=300']);
  const out = memStorage(); const calls = [];
  await C.pullState(out, async (m, p) => { calls.push(p); return { body: {}, next: null }; });
  assert.deepEqual(calls, []); assert.equal(out.getItem(C.KEY), null);
});

test('syncAll is sync(): the queue, then the read, then the device log is cleared; expire keeps the queue', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  const api = C.createApi(nodeFetch, () => C.load(storage).auth.token, base);
  C.enqueue(storage, 'price.set', { prices: { 18: 105000, 21: 125000, 24: 145000 } });
  assert.equal(C.load(storage).auL[0].type, 'تحديث سعر', 'the device log names it as core.js does');
  const sum = await C.syncAll(storage, api);
  assert.deepEqual(sum, { sent: 1, applied: 1, rejected: [] });
  const s = C.load(storage);
  assert.deepEqual([s.outbox, s.auL], [[], []]);
  assert.equal(s.prices['21'], 125000, 'read back from the server');
  assert.equal(s.sl[0].type, 'تحديث سعر', 'the sync log names it as core.js does');
  C.enqueue(storage, 'price.set', { prices: { 21: 1 } });
  C.expire(storage);
  const e = C.load(storage);
  assert.deepEqual([e.auth, e.expired, e.outbox.length], [null, 1, 1]);
  assert.equal(await C.syncAll(storage, api), null, 'no session: nothing');
  C.update(storage, (x) => { x.sid = 'S1'; });
  C.enqueue(storage, 'attempt.log', { kind: 'blocked', detail: 'تفصيل من العملية' });
  assert.deepEqual([C.load(storage).auL[0].type, C.load(storage).auL[0].det], ['محاولة منع', 'تفصيل من العملية'], 'det falls back to payload.detail, as enq');
  assert.equal(C.auLabel('attempt.log', { kind: 'abandoned' }), 'قبض غير مؤكد'); assert.equal(C.auLabel('attempt.log', {}), 'محاولة منع');
});

test('pullState fills what the server leaves out as refresh() does: defaults, and the conflicts cursor', async () => {
  const seed = JSON.parse(saved);
  const storage = memStorage({ [C.KEY]: JSON.stringify(seed) });
  await C.pullState(storage, async (m, p) => ({ body: p === '/state' ? { items: [], wages: {}, prices: {}, store: { name: 'x' } } : { rows: [] }, next: p === '/conflicts' ? 'abc' : null }));
  const s = C.load(storage);
  assert.deepEqual([s.ptk, s.orgs, s.am, s.cu, s.br, s.wa, s.myBr, s.totp, s.me, s._n_cf], [{}, [], [], [], [], [], 'main', false, null, 'abc']);
});

// M3.2.0, the coordinator's review of #207: the two interfaces share one storage, so pullState writes nothing when the user logged out
// or entered another store while it read, and it keeps every local invoice whose operation is still in the queue (refresh() empties invL).
test('pullState writes nothing when the session changed while it read', async () => {
  for (const change of [(s) => { s.auth = null; }, (s) => { s.auth = { ...s.auth, store_id: 'S-other' }; }]) {
    const storage = memStorage({ [C.KEY]: saved });
    const real = C.createApi(nodeFetch, () => JSON.parse(saved).auth.token, base);
    const api = async (m, p, b) => { if (p === '/invoices') C.update(storage, change); return real(m, p, b); };
    const before = C.load(storage);
    C.update(storage, (s) => { s.prices = { 21: 7 }; });
    await C.pullState(storage, api);
    const s = C.load(storage);
    assert.deepEqual([s.prices, s.items], [{ 21: 7 }, before.items], 'nothing of the store was written');
  }
});
test('pullState keeps the local invoices whose operation is still queued', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  const api = C.createApi(nodeFetch, () => C.load(storage).auth.token, base);
  const sid = C.load(storage).auth.store_id;
  C.update(storage, (s) => {
    s.outbox.push({ op_id: 'q1', type: 'sale', payload: {}, t: 1, sid });
    s.invL = [{ op_id: 'q1', mark: 'queued' }, { op_id: 'sent', mark: 'gone' }, { mark: 'no op' }];
  });
  await C.pullState(storage, api);
  assert.deepEqual(C.load(storage).invL, [{ op_id: 'q1', mark: 'queued' }]);
});

// M3.3.0 (the M3.3 plan, decisions 1 and 2): the inventory helpers in web/src/app/items.ts against the real core.js in jsdom. The
// expected price comes from priceItem in lib/domain/engine.ts, and must show what calc shows for every carat and origin (with a wage,
// without one, scrap, and «غير محدد», whose stamp is 0 in calc), weight and mithqal; a carat with no price is null where calc shows a
// metal of 0. The filter keeps what ilist keeps, branch included. And pullState keeps the items whose operations are still queued.
const I = require('../web/src/app/items.ts');
test('expected() shows what calc shows, from the engine; a carat with no price is null', async () => {
  const dom = await oldApp(saved);
  const cases = [];
  for (const mithqal_g of [undefined, 4.25]) {
    const st = { name: 'x', stamp_fee: 2500, ...(mithqal_g ? { mithqal_g } : {}) };
    const prices = { 18: 98000, 21: 121500, 22: 127333, 24: 141000 }; // 9 and 14 have no price
    const wages = { 'تركي': { 18: 6000, 21: 7500, 22: 7000, 24: 3000, 9: 5000 }, 'عراقي': { 21: 4333 } };
    ev(dom, `D.st=${JSON.stringify(st)};D.prices=${JSON.stringify(prices)};D.wages=${JSON.stringify(wages)}`);
    const s = { st, prices, wages };
    for (const k of [9, 14, 18, 21, 22, 24]) for (const origin of ['تركي', 'عراقي', 'إماراتي', 'كسر', 'غير محدد']) for (const w of [0.1, 3.33, 18.4, 46.37, 100000]) {
      const item = { w, k, origin };
      const old = JSON.parse(ev(dom, `JSON.stringify(calc(${JSON.stringify(item)}))`)), mine = I.expected(s, item);
      if (old.gp > 0) assert.deepEqual(mine, { metal: old.m, wage: old.w, stamp: old.s, total: old.t }, JSON.stringify({ item, mithqal_g }));
      else assert.equal(mine, null, JSON.stringify(item));
      cases.push(item);
    }
  }
  assert.equal(cases.length, 300);
  assert.deepEqual(I.expected({ st: {}, prices: { 21: 0 }, wages: {} }, { w: 1, k: 21, origin: 'تركي' }), null, 'a price of 0 is no price');
  dom.window.close();
});
test('filterItems keeps what ilist keeps, for the selected branch; counts and totals', async () => {
  const dom = await oldApp(saved);
  const list = [
    { id: 'it-a1', name: 'خاتم', w: 4.6, k: 21, origin: 'تركي', status: 'جديد', stamped: true, barcode: 'GD5E0A13', branch: 'main' },
    { id: 'it-a2', name: 'سوار', w: 12, k: 21, origin: 'عراقي', status: 'محجوزة', stamped: true, barcode: 'GD91B7C2', branch: 'b2' },
    { id: 'it-a3', name: 'محبس', w: 9.1, k: 18, origin: 'عراقي', status: 'جديد', stamped: false, barcode: 'X18', branch: 'main' },
    { id: 'it-a4', name: 'كسر خاتم', w: 3, k: 18, origin: 'كسر', status: 'كسر', stamped: true, barcode: 'GD00000004', branch: 'main' },
    { id: 'it-a5', name: 'أمانة', w: 5, k: 21, origin: 'غير محدد', status: 'أمانة', stamped: true, barcode: 'AM000005', branch: 'main' },
    { id: 'it-a6', name: 'طقم 21', w: 46.3, k: 22, origin: 'تركي', status: 'عند الورشة', stamped: true, barcode: 'GD2F81AA', branch: 'b2' },
  ];
  ev(dom, `D.items=${JSON.stringify(list)};D.prices={18:98000,21:121000,22:127000,24:141000}`);
  const filters = [{}, { q: '21' }, { q: 'GD9' }, { q: '9.1' }, { q: 'خاتم' }, { k: '21' }, { k: '18' }, { o: 'عراقي' }, { o: 'كسر' }, { s: 'جديد' }, { s: 'أمانة' }, { k: '21', o: 'تركي', s: 'جديد' }, { q: 'لا شيء' }];
  for (const brSel of ['', 'main', 'b2']) for (const f0 of filters) {
    const f = { q: '', k: '', o: '', s: '', ...f0 };
    ev(dom, `D.brSel=${JSON.stringify(brSel)};I_=Object.assign(I_,${JSON.stringify(f)})`);
    const old = [...ev(dom, 'ilist()').matchAll(/itemModal\('([^']+)'\)/g)].map((m) => m[1]);
    assert.deepEqual(I.filterItems(I.items({ items: list, brSel }), f).map((i) => i.id), old, JSON.stringify({ brSel, f }));
  }
  assert.deepEqual(I.filterItems(list, { q: '', k: '', o: '', s: '', unstamped: true }).map((i) => i.id), ['it-a3']);
  assert.deepEqual(I.counts(list), { status: { 'جديد': 2, 'محجوزة': 1, 'كسر': 1, 'أمانة': 1, 'عند الورشة': 1 }, unstamped: 1 });
  const t = I.totals(list);
  assert.equal(t.n, 5, 'the amanat are not the store’s'); assert.equal(Math.round(t.w * 100), 7500);
  assert.equal(I.mq({ st: {} }, 18.4), '3.68'); assert.equal(I.mq({ st: { mithqal_g: 4.25 } }, 8.5), '2'); assert.equal(I.g(12), '12');
  dom.window.close();
});
test('pullState keeps the items whose operations are still queued, as core.js shows them when it queues them', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  const api = C.createApi(nodeFetch, () => C.load(storage).auth.token, base);
  const auth = C.load(storage).auth;
  const s0 = await stateOf(auth.token), origin = (s0.origins[0] || {}).name;
  // an item on the server, then three queued operations on it and two new items, as if added while a sync was on its way
  const onServer = C.uid();
  C.enqueue(storage, 'item.add', { item: { id: onServer, name: 'قلادة الخادم', w: 18.4, k: 21, origin, stamped: false, status: 'جديد', note: '' } });
  assert.equal((await C.pushAll(storage, api)).applied, 1);
  const a = C.uid(), b = C.uid();
  C.enqueue(storage, 'item.add', { item: { id: a, name: 'خاتم معلّق', w: 4.6, k: 21, origin, stamped: true, status: 'جديد', note: '' } });
  C.enqueue(storage, 'item.add', { item: { id: b, name: 'سوار معلّق', w: 12, k: 18, origin, stamped: false, status: 'محجوزة', note: 'أم علي', barcode: 'MY-CODE' } });
  C.enqueue(storage, 'item.setstatus', { item_id: onServer, status: 'محجوزة', note: '  أبو حسن ' });
  C.enqueue(storage, 'item.stamp', { item_id: onServer, stamp_no: ' 004182 ' });
  C.enqueue(storage, 'item.setstatus', { item_id: a, status: 'عند الورشة', note: '' });
  C.enqueue(storage, 'item.setstatus', { item_id: 'gone', status: 'جديد', note: '' });
  await C.pullState(storage, api);
  const items = C.load(storage).items, by = (id) => items.find((i) => i.id === id);
  assert.deepEqual(items.slice(0, 2).map((i) => i.id), [b, a], 'the queued items first, the newest on top, as core.js unshifts them');
  assert.deepEqual(by(a), { status: 'عند الورشة', note: '', id: a, name: 'خاتم معلّق', w: 4.6, k: 21, origin, stamped: true, stamp_no: null, barcode: 'GD' + a.slice(0, 8) });
  assert.deepEqual([by(b).barcode, by(b).status, by(b).note], ['MY-CODE', 'محجوزة', 'أم علي']);
  assert.deepEqual([by(onServer).status, by(onServer).note, by(onServer).stamped, by(onServer).stamp_no], ['محجوزة', 'أبو حسن', true, '004182'], 'the queued status and stamp on the server’s item');
  assert.ok(!by('gone'), 'an operation on an item that is not there adds nothing');
  // once they are sent, the server's own items replace them
  assert.equal((await C.pushAll(storage, api)).applied, 5);
  await C.pullState(storage, api);
  const after = C.load(storage).items;
  assert.equal(after.filter((i) => [a, b].includes(i.id)).length, 2);
  assert.equal(after.find((i) => i.id === a).status, 'عند الورشة');
  assert.equal(after.find((i) => i.id === onServer).stamp_no, '004182');
  assert.deepEqual(C.withQueued(null, []), []);
  const op = (type, payload) => ({ op_id: C.uid(), type, payload, t: 1, sid: 's' });
  assert.deepEqual(C.withQueued([{ id: 'x1', status: 'محجوزة', note: 'n' }], [op('item.setstatus', { item_id: 'x1', status: 'جديد', note: 'y' })]), [{ id: 'x1', status: 'جديد', note: '' }], 'back to new clears the note, as setSt');
  assert.deepEqual(C.withQueued([{ id: 'x1', name: 'من الخادم' }], [op('item.add', { item: { id: 'x1', name: 'محلي' } })]), [{ id: 'x1', name: 'من الخادم' }], 'an item the server already has is not added twice');
  assert.deepEqual(C.withQueued([{ id: 'x1' }, { nope: 1 }], [op('sale', { items: ['x1'] })]), [{ id: 'x1' }], 'other operations and rows without an id are left out of the replay');
});
