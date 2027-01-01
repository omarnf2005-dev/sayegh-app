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
// M4.1.0: الواجهة القديمة من نسختها المجمّدة (test-pg/fixtures/old-ui/)، لا مما يخدمه الخادم، فيبقى هذا الملف بعد حذفها من public/.
const OLD = require('./lib/old-ui.cjs');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await wait(50); } return false; };
const memStorage = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), _m: m }; };

let db, dir, srv, base;
const doms = [];
async function oldApp(seed) {
  const dom = new JSDOM(OLD.oldIndex(), {
    url: base + '/', runScripts: 'dangerously', pretendToBeVisual: true,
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
  const src = OLD.read('core.js');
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
  C.enqueue(storage, 'scrap.buy', { w: 2, k: 21, price: 114000, received: true }); // M3.4.4: an invoice, so both sides read /invoices?op=1
  const r = await C.pushAll(storage, api);
  assert.equal(r.applied, 5, JSON.stringify(r));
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
    const dom = new JSDOM(OLD.oldIndex(), { url: base + '/', runScripts: 'dangerously', pretendToBeVisual: true, beforeParse(w) {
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
  assert.ok(o.invS.length && o.invS.every((v) => typeof v.op_id === 'string' && v.op_id), 'both read the invoices with their operation ids (M3.4.4)');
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
  assert.deepEqual(seen, ['/state', '/invoices?op=1', '/prices/history?days=30', '/audit?limit=300']);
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
    const api = async (m, p, b) => { if (p === '/invoices?op=1') C.update(storage, change); return real(m, p, b); };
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
  assert.deepEqual(C.withQueued([{ id: 'x1' }, { nope: 1 }], [op('price.set', { item_id: 'x1' })]), [{ id: 'x1' }], 'other operations and rows without an id are left out of the replay');
});

// M3.4.0 (خطة M3.4): أساس البيع. الحمولة والوصف والفاتورة المحلية وحذف القطع كما sell() وexBuy() الحقيقيتين في core.js، والمحاولات
// الممنوعة كما pick() وcancelSale()، وما يمنعه saleProblem هو ما يرفضه الخادم برسالته نفسها، والبيع والكسر المعلّقان في pullState.
const S = require('../web/src/app/sale.ts');
const saleState = (over = {}) => ({
  auth: { token: 't', store_id: 'st1', user: { name: 'البائع أحمد', role: 'seller' } }, sid: 'st1', myBr: 'main', outbox: [], auL: [], invL: [],
  st: { name: 'x', stamp_fee: 2500, aml_usd: 4000, usd_rate: 1310, scrap_pct: 92, aml_enforce: 0 },
  prices: { 18: 98000, 21: 121500, 22: 127333, 24: 141000 }, ptk: { 18: 1700000000000, 21: 1700000300000, 24: 1700000000000 },
  wages: { 'تركي': { 18: 6000, 21: 7500 }, 'عراقي': { 21: 4333 } },
  items: [
    { id: 'it-s1', name: 'قلادة', w: 18.4, k: 21, origin: 'تركي', status: 'جديد', stamped: true, barcode: 'GD000001', note: '', branch: 'main' },
    { id: 'it-s2', name: 'حلق', w: 6.2, k: 21, origin: 'عراقي', status: 'جديد', stamped: true, barcode: 'GD000002', note: '', branch: 'main' },
    { id: 'it-s3', name: 'محبس', w: 9.15, k: 18, origin: 'إماراتي', status: 'جديد', stamped: false, barcode: 'GD000003', note: '', branch: 'main' },
    { id: 'it-s4', name: 'طقم كبير', w: 400, k: 24, origin: 'تركي', status: 'جديد', stamped: true, barcode: 'GD000004', note: '', branch: 'main' },
    { id: 'it-s5', name: 'سوار', w: 12, k: 21, origin: 'تركي', status: 'محجوزة', stamped: true, barcode: 'GD000005', note: 'سارة محمود', branch: 'main' },
    { id: 'it-s6', name: 'كسر خاتم', w: 3, k: 18, origin: 'كسر', status: 'كسر', stamped: true, barcode: 'KS000006', note: '', branch: 'main' },
    { id: 'it-s7', name: 'خاتم عيار 9', w: 2, k: 9, origin: 'تركي', status: 'جديد', stamped: true, barcode: 'GD000007', note: '', branch: 'main' },
  ],
  ...over,
});
// INV.6: الفاتورة المحلية تحمل أيضاً طريقة العرض وبيانات البطاقة والفرع للطباعة، وليست في القديمة؛ تُفحص وحدها (extras).
const strip = (inv) => { const { op_id, t, print_mode, card_bank, card_last4, branch_id, verify_token, ...rest } = inv; return rest; };
// L.13.3b: the receipt's verification code is new in the payload and the local invoice (core.js had none): the same 32-hex code in both
// H2: and what the receipt was priced with (quote), which the old interface did not send: its total and each line's gram price and stamp are the local invoice's
const noVt = (op, inv) => {
  const { verify_token, quote, ...payload } = op.payload; assert.match(verify_token, /^[0-9a-f]{32}$/); assert.equal(inv.verify_token, verify_token, 'the local invoice prints the code it sent');
  assert.equal(!!quote, op.type === 'sale', 'a sale carries its quote, a scrap sheet none');
  if (quote) assert.equal(quote.total, inv.total);
  if (quote) assert.deepEqual(inv.lines.map((l) => [quote.lines[l.item.id].gp, quote.lines[l.item.id].stamp]), inv.lines.map((l) => [l.gp, l.stamp]));
  return payload;
};
const extras = (inv) => [inv.print_mode, inv.card_bank, inv.card_last4, inv.branch_id];
const oldSet = (dom, s) => ev(dom, `syncing=true;D.auth.user.name=${JSON.stringify(s.auth.user.name)};D.items=${JSON.stringify(s.items)};D.prices=${JSON.stringify(s.prices)};D.ptk=${JSON.stringify(s.ptk)};D.wages=${JSON.stringify(s.wages)};D.st=${JSON.stringify(s.st)};D.outbox=[];D.invL=[];D.auL=[]`);
const newStorage = (s) => memStorage({ [C.KEY]: JSON.stringify({ ...C.defaults(), ...s }) });

test('sell() queues the sale, its description and its local invoice as core.js does, and drops the sold items', async () => {
  const dom = await oldApp(saved);
  const carts = [
    { ids: ['it-s1'] },
    { ids: ['it-s1', 'it-s2', 'it-s3'], pay: 'card', card: '  POS-77 ' },
    { ids: ['it-s2', 'it-s1'], wg: { 'it-s1': 9000, 'it-s2': null } },
    { ids: ['it-s1'], wg: { 'it-s1': 0 }, exOp: 'op-scrap-1', cu: 'cu-1' },
    { ids: ['it-s4'], enforce: 1, cn: ' علي حسن ', ci: ' A123 ' },
    { ids: ['it-s3'], cn: 'علي', ci: 'A1' }, // under the limit: no customer, as old
  ];
  for (const c0 of carts) {
    const s = saleState();
    if (c0.enforce) s.st.aml_enforce = 1;
    const cart = { ...S.emptyCart(), ok: true, us: true, ...c0 }; delete cart.enforce;
    oldSet(dom, s);
    const old = JSON.parse(ev(dom, `P_=Object.assign(P0(),${JSON.stringify({ ...cart, ok: 1, us: 1 })});sell();JSON.stringify({op:D.outbox[D.outbox.length-1],prev:D.outbox[D.outbox.length-2]||null,au:D.auL[0],au1:D.auL[1]||null,inv:D.invL[0],ids:D.items.map(i=>i.id)})`));
    assert.equal(S.saleProblem(s, cart), null, JSON.stringify(c0));
    const storage = newStorage(s), { op, inv } = S.sell(storage, s, cart), after = C.load(storage);
    // an unstamped piece (the owner's explicit approval 2026-12-24): attempt.log «unstamped» just before the sale, in both
    const un = c0.ids.includes('it-s3'), prev = after.outbox[after.outbox.length - 2] || null;
    assert.equal(!!prev && prev.type === 'attempt.log', un, 'logged only for an unstamped piece: ' + JSON.stringify(c0));
    if (un) { assert.deepEqual([prev.type, prev.payload], [old.prev.type, old.prev.payload]); assert.deepEqual([after.auL[1].type, after.auL[1].det], [old.au1.type, old.au1.det]); assert.equal(after.auL[1].type, 'تنبيه وسم'); }
    assert.deepEqual([op.type, noVt(op, inv)], [old.op.type, old.op.payload], JSON.stringify(c0));
    assert.deepEqual([after.auL[0].type, after.auL[0].det], [old.au.type, old.au.det]);
    assert.deepEqual(strip(inv), strip(old.inv));
    assert.deepEqual(strip(after.invL[0]), strip(old.inv), 'the local invoice is in invL');
    assert.deepEqual(extras(inv), ['detailed', null, null, 'main'], 'INV.6: detailed by default, no card details, the branch');
    assert.equal(after.invL[0].op_id, op.op_id);
    assert.deepEqual(after.items.map((i) => i.id), old.ids, 'the sold items are gone, as sell() drops them');
  }
  // the confirmation for an unstamped piece: needed by both, after everything the server refuses
  {
    const st = saleState(); oldSet(dom, st);
    for (const ids of [['it-s3'], ['it-s1', 'it-s3'], ['it-s1']]) for (const us of [0, 1]) {
      const old = ev(dom, `P_=Object.assign(P0(),${JSON.stringify({ ids, ok: 1, us })});blocked()`), mine = S.saleProblem(st, { ...S.emptyCart(), ids, ok: true, us: !!us });
      assert.equal(!!mine, old, JSON.stringify({ ids, us }));
      if (ids.includes('it-s3') && !us) assert.equal(mine, S.UNSTAMPED_CONFIRM);
    }
    assert.equal(S.saleProblem(st, { ...S.emptyCart(), ids: ['it-s3'], ok: false, us: false }), 'لا تُعتمد الفاتورة إلا بعد تأكيد قبض كامل المبلغ.', 'what the server refuses comes first');
    assert.deepEqual(S.unstampedIn(st, { ids: ['it-s1', 'it-s3', 'it-s2'] }).map((i) => i.id), ['it-s3']);
    { const en = { ...st, st: { ...st.st, aml_enforce: 1 } };
      const aml = S.saleProblem(en, { ...S.emptyCart(), ids: ['it-s4'], ok: true });
      assert.ok(aml && aml !== S.UNSTAMPED_CONFIRM, 'the identity rule');
      assert.equal(S.saleProblem(en, { ...S.emptyCart(), ids: ['it-s4', 'it-s3'], ok: true, us: true }), aml, 'confirming an unstamped piece never skips the identity rule'); }
    const pos = (ids) => ev(dom, `P_=Object.assign(P0(),${JSON.stringify({ ids, ok: 1 })});V.pos()`);
    assert.ok(pos(['it-s1', 'it-s3']).includes('هذه القطعة غير موسومة. يجب وسمها قبل عرضها للبيع') && pos(['it-s1', 'it-s3']).includes('id="pus"'), 'the old sale shows the warning and the confirmation');
    assert.ok(!pos(['it-s1']).includes('id="pus"') && !pos(['it-s1']).includes('غير موسومة'), 'not for stamped pieces');
    ev(dom, "P_=Object.assign(P0(),{ids:['it-s3'],ok:1,us:1});pick('it-s1')"); assert.equal(ev(dom, 'P_.us'), 0, 'a new piece clears it in the old sale too');
  }
  // above the limit with the identity rule off: old sends nothing; the new screen sends what the seller wrote (decision 5)
  const s = saleState(), cart = { ...S.emptyCart(), ok: true, ids: ['it-s4'], cn: ' علي ', ci: ' A9 ' };
  assert.deepEqual(S.salePayload(s, cart).customer, { name: 'علي', id_no: 'A9' });
  assert.equal(S.salePayload(s, { ...cart, ci: '' }).customer, undefined, 'only both together');
  dom.window.close();
});

test('buyScrap() queues scrap.buy, its scrap item and its local invoice as exBuy() does; the price is never rounded', async () => {
  const dom = await oldApp(saved);
  for (const x of [{ w: 3.3, k: 21, price: 111780 }, { w: 1000, k: 24, price: 130000, enforce: 1, cn: ' أم علي ', ci: ' Z77 ' }, { w: 0.05, k: 18, price: 90160 }]) {
    const s = saleState();
    if (x.enforce) s.st.aml_enforce = 1;
    oldSet(dom, s);
    const old = JSON.parse(ev(dom, `view='ex';render();$('#xw').value='${x.w}';$('#xk').value='${x.k}';$('#xg').value='${x.price}';xp();`
      + (x.enforce ? `$('#xcn').value=${JSON.stringify(x.cn)};$('#xci').value=${JSON.stringify(x.ci)};` : '')
      + "exBuy();JSON.stringify({op:D.outbox[D.outbox.length-1],au:D.auL[0],inv:D.invL[0],it:D.items[0],ex:P_.exOp})"));
    // INV.6: فوق حد الإبلاغ بلا هوية تأكيد على الشاشة وحدها (aw)، والقديمة بلا تأكيد
    // L8: above the store's scrap price, a confirm on the screen alone (pw), as aw; the old app has none
    const sc = { w: x.w, k: x.k, price: x.price, cn: x.cn || '', ci: x.ci || '', aw: true, pw: true };
    assert.equal(S.scrapProblem(s, sc), null);
    const storage = newStorage(s), { op, inv } = S.buyScrap(storage, s, sc), after = C.load(storage);
    assert.equal(old.ex, old.op.op_id, 'step 2 sells with this operation');
    assert.deepEqual([op.type, noVt(op, inv)], [old.op.type, old.op.payload], JSON.stringify(x));
    assert.deepEqual([after.auL[0].type, after.auL[0].det], [old.au.type, old.au.det]);
    const norm = (v, id) => JSON.parse(JSON.stringify(v).split(id).join('OP').split(id.slice(0, 6)).join('OP6'));
    const { gp_t: a, ...l1 } = old.inv.lines[0], { gp_t: b, ...l2 } = inv.lines[0];
    assert.deepEqual(norm({ ...strip(inv), lines: [l2] }, op.op_id), norm({ ...strip(old.inv), lines: [l1] }, old.op.op_id));
    assert.ok(Math.abs(a - old.op.t) < 1000 && b === op.t);
    assert.deepEqual([inv.print_mode, inv.branch_id], ['detailed', 'main'], 'INV.6: a scrap sheet is detailed, in its branch');
    assert.deepEqual(norm(after.items[0], op.op_id), norm(old.it, old.op.op_id), 'the scrap item on top, as exBuy() adds it');
    assert.equal(after.invL[0].op_id, op.op_id);
  }
  const s = saleState();
  assert.equal(S.scrapDefault(s, 21), Math.round(121500 * 92 / 100));
  assert.equal(S.scrapDefault(s, 21), JSON.parse(ev(dom, `D.prices=${JSON.stringify(s.prices)};D.st=${JSON.stringify(s.st)};scrapDef(21)`)));
  assert.equal(S.scrapDefault({ st: {}, prices: { 21: 100000 } }, 21), 93000, 'scrap_pct 93 when unset');
  const base0 = { w: 3, k: 21, price: 111000, cn: '', ci: '' };
  assert.equal(S.scrapProblem(s, { ...base0, price: 111000.5 }), 'اكتب سعر الغرام عدداً صحيحاً بلا كسور', 'old rounds; the new screen refuses');
  assert.equal(S.scrapProblem(s, { ...base0, w: 0 }), 'أدخل الوزن والسعر');
  assert.equal(S.scrapProblem(s, { ...base0, price: 0 }), 'أدخل الوزن والسعر');
  assert.equal(S.scrapProblem(s, { ...base0, w: 100000, aw: true }), null); // INV.6: فوق الحد، مؤكَّداً
  assert.equal(S.scrapProblem(s, { ...base0, w: 100000.01 }), 'الوزن 100,000 غرام على الأكثر');
  assert.equal(S.scrapProblem(s, { ...base0, k: 20 }), 'عيار غير صالح');
  assert.equal(S.scrapProblem(s, { ...base0, price: 1e9 + 1 }), 'سعر الغرام غير صالح');
  const big = { ...base0, w: 1000 }, sOn = saleState({ st: { ...s.st, aml_enforce: 1 } });
  assert.equal(S.scrapProblem(sOn, big), 'تجاوزت العملية الحد القانوني: اسم الزبون ورقم هويته إلزاميان.');
  assert.equal(S.scrapProblem(sOn, { ...big, cn: 'علي', ci: 'A1' }), null);
  // INV.6 (قرار المالك 2026-12-29: تنبيه وتأكيد ولا منع): القاعدة معطّلة، فوق الحد بلا هوية يطلب التأكيد على الشاشة، ثم لا يُرفض
  assert.equal(S.scrapProblem(s, big), S.AML_CONFIRM, 'the rule off: confirm first');
  assert.equal(S.scrapProblem(s, { ...big, aw: true }), null, 'the rule off, confirmed: flagged by the server, not refused');
  assert.equal(S.scrapProblem(s, { ...big, cn: 'علي', ci: 'A1' }), null, 'with the ID nothing to confirm');
  assert.equal(S.scrapProblem(sOn, { ...big, aw: true }), 'تجاوزت العملية الحد القانوني: اسم الزبون ورقم هويته إلزاميان.', 'the rule on: confirming never replaces the ID');
  assert.throws(() => S.buyScrap(newStorage(s), s, { ...base0, w: 0 }), /أدخل الوزن والسعر/);
  dom.window.close();
});

test('pickProblem() and cancelSale() log the attempts that pick() and cancelSale() log', async () => {
  const dom = await oldApp(saved);
  const s = saleState();
  for (const id of ['it-s5', 'it-s6', 'it-s1']) {
    oldSet(dom, s);
    const old = JSON.parse(ev(dom, `const n0=D.outbox.length;pick('${id}');JSON.stringify({op:D.outbox.length>n0?D.outbox[D.outbox.length-1]:null,toast:$('#toast').textContent,au:D.auL[0]||null})`));
    const it = s.items.find((i) => i.id === id), mine = S.pickProblem(it);
    if (!old.op) { assert.equal(mine, null, id); continue; }
    assert.deepEqual({ kind: mine.kind, detail: mine.detail }, old.op.payload, id);
    assert.equal('⛔ ' + mine.message, old.toast.trim());
    const storage = newStorage(s), op = S.logAttempt(storage, mine.kind, mine.detail), au = C.load(storage).auL[0];
    assert.deepEqual([op.type, op.payload, au.type, au.det], [old.op.type, old.op.payload, old.au.type, old.au.det]);
  }
  assert.equal(S.pickProblem({ name: 'x', status: 'مُسلَّمة', origin: 'تركي' }).kind, 'blocked_item');
  assert.equal(S.pickProblem({ name: 'x', status: 'جديد', origin: 'كسر' }).kind, 'mixed', 'a scrap origin is scrap whatever its status');
  for (const c of [{ ids: ['it-s1', 'it-s2'], ok: 0 }, { ids: ['it-s1'], ok: 1 }, { ids: [], ok: 0 }]) {
    oldSet(dom, s);
    const old = JSON.parse(ev(dom, `P_=Object.assign(P0(),${JSON.stringify(c)});const n0=D.outbox.length;cancelSale();JSON.stringify({op:D.outbox.length>n0?D.outbox[D.outbox.length-1]:null,au:D.auL[0]||null})`));
    const storage = newStorage(s), op = S.cancelSale(storage, s, { ...S.emptyCart(), ...c, ok: !!c.ok }), au = C.load(storage).auL[0];
    if (!old.op) { assert.equal(op, null); continue; }
    assert.deepEqual([op.type, op.payload, au.type, au.det], [old.op.type, old.op.payload, old.au.type, old.au.det]);
  }
  dom.window.close();
});

test('saleProblem() refuses before the queue what the server refuses, with its message', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  const api = C.createApi(nodeFetch, () => C.load(storage).auth.token, base);
  const s0 = await stateOf(C.load(storage).auth.token), origin = (s0.origins[0] || {}).name;
  const id = () => C.uid(), ok = id(), held = id(), nine = id(), big = id();
  C.enqueue(storage, 'price.set', { prices: { 18: 104000, 21: 124000, 24: 144000 } });
  C.enqueue(storage, 'settings.set', { aml_usd: 4000, usd_rate: 1310, aml_enforce: true });
  for (const [iid, name, w, k, o, status, note] of [[ok, 'خاتم', 4.2, 21, origin, 'جديد', ''], [held, 'سوار', 12, 21, origin, 'محجوزة', 'أم علي'], [nine, 'عيار 9', 2, 9, origin, 'جديد', ''], [big, 'طقم', 1000, 21, origin, 'جديد', '']]) {
    C.enqueue(storage, 'item.add', { item: { id: iid, name, w, k, origin: o, stamped: true, status, note } });
  }
  const scrapIt = 'ks-' + C.enqueue(storage, 'scrap.buy', { w: 2, k: 18, price: 95000, received: true }).op_id;
  const r0 = await C.pushAll(storage, api);
  assert.equal(r0.applied, 7, JSON.stringify(r0));
  await C.pullState(storage, api);
  const cases = [
    [{ ids: [held] }], [{ ids: [scrapIt] }], [{ ids: [ok], pay: 'card', card: '  ' }], [{ ids: [ok], wg: { [ok]: 1.5 } }], [{ ids: [ok], wg: { [ok]: -1 } }],
    [{ ids: [nine] }], [{ ids: [big] }], [{ ids: [big], cn: 'علي', ci: '' }], [{ ids: [ok, held] }],
  ];
  for (const [c0] of cases) {
    const s = C.load(storage), cart = { ...S.emptyCart(), ok: true, ...c0 }, mine = S.saleProblem(s, cart);
    assert.ok(mine, JSON.stringify(c0));
    C.enqueue(storage, 'sale', S.salePayload(s, cart));
    const r = await C.pushAll(storage, api);
    assert.equal(r.applied, 0, JSON.stringify(c0));
    assert.equal(r.rejected[0].message, mine, JSON.stringify(c0));
  }
  const s = C.load(storage);
  const good = { ...S.emptyCart(), ok: true, ids: [big], cn: ' علي حسن ', ci: ' A123 ' };
  assert.equal(S.saleProblem(s, good), null);
  const { op } = S.sell(storage, s, good);
  await C.pullState(storage, api);
  assert.ok(!C.load(storage).items.some((i) => i.id === big), 'a queued sale keeps its item out of the list read meanwhile');
  const r = await C.pushAll(storage, api);
  assert.equal(r.applied, 1, JSON.stringify(r));
  assert.ok(C.load(storage).invS.some((v) => v.op_id === op.op_id && v.no), 'the local invoice gets its number');
  // the rest are local, with no server message to match
  const t = saleState();
  assert.equal(S.saleProblem(t, S.emptyCart()), 'أضف قطعة إلى الفاتورة');
  assert.equal(S.saleProblem(t, { ...S.emptyCart(), ok: true, ids: ['it-s1', 'it-s1'] }), 'قائمة القطع غير صالحة');
  assert.equal(S.saleProblem(t, { ...S.emptyCart(), ok: true, ids: Array.from({ length: 21 }, (_, i) => 'x' + i) }), 'قائمة القطع غير صالحة');
  assert.equal(S.saleProblem(t, { ...S.emptyCart(), ok: true, ids: ['nope'] }), 'قطعة غير موجودة');
  assert.equal(S.saleProblem(t, { ...S.emptyCart(), ids: ['it-s1'] }), 'لا تُعتمد الفاتورة إلا بعد تأكيد قبض كامل المبلغ.');
  const two = saleState({ items: [{ ...t.items[0] }, { ...t.items[1], branch: 'b2' }] });
  assert.equal(S.saleProblem(two, { ...S.emptyCart(), ok: true, ids: ['it-s1', 'it-s2'] }), 'لا يمكن جمع قطع من فروع مختلفة في فاتورة واحدة');
  assert.equal(S.saleProblem(two, { ...S.emptyCart(), ok: true, ids: ['it-s2'] }), 'هذه القطعة في فرع آخر');
  const owner = saleState({ items: two.items, auth: { ...t.auth, user: { name: 'المالك', role: 'owner' } } });
  assert.equal(S.saleProblem(owner, { ...S.emptyCart(), ok: true, ids: ['it-s2'] }), null, 'the owner sells from any branch');
  assert.equal(S.saleProblem(saleState({ items: [{ ...t.items[0], branch: undefined }] }), { ...S.emptyCart(), ok: true, ids: ['it-s1'] }), null, 'a local item is in the device’s branch');
  const huge = saleState({ items: [{ ...t.items[0], w: 1e11 }] });
  assert.equal(S.saleProblem(huge, { ...S.emptyCart(), ok: true, ids: ['it-s1'] }), 'الإجمالي يتجاوز الحد المسموح');
  assert.equal(S.saleProblem(saleState({ st: { ...t.st, aml_enforce: 1, usd_rate: 0 } }), { ...S.emptyCart(), ok: true, ids: ['it-s1'] }), 'إعداد الحد القانوني غير صالح: لا يمكن التحقق من هوية الزبون. راجع حد الدولار وسعر الصرف في الإعدادات.', 'fail closed');
  assert.throws(() => S.sell(newStorage(t), t, S.emptyCart()), /أضف قطعة/);
});

test('cart totals, the limit and the wage field', () => {
  const s = saleState(), c = { ...S.emptyCart(), ids: ['it-s1', 'it-s7'], wg: { 'it-s1': 9000 } };
  const [l1, l2] = S.lines(s, c);
  assert.deepEqual(l1.price, I.expected(s, s.items[0], 9000));
  assert.equal(l1.gp, 121500);
  assert.equal(l2.price, null);
  assert.deepEqual(S.cartTotal(s, c), { t: l1.price.total, miss: true });
  assert.deepEqual(S.cartTotal(s, { ...c, ids: ['it-s1'] }), { t: l1.price.total, miss: false });
  assert.equal(S.threshold(s), 4000 * 1310);
  assert.equal(S.over(s, 5240000), false, 'the rule off');
  assert.equal(S.aboveLimit(s, 5240000), true);
  assert.equal(S.aboveLimit(s, 5239999), false);
  const on = saleState({ st: { ...s.st, aml_enforce: 1 } });
  assert.equal(S.over(on, 5240000), true); assert.equal(S.over(on, 5239999), false);
  assert.deepEqual(S.parseWage(''), { value: null }); assert.deepEqual(S.parseWage(' 0 '), { value: 0 }); assert.deepEqual(S.parseWage('9000'), { value: 9000 });
  for (const v of ['1.5', '-1', '1e3', 'abc', '99999999999999999']) assert.ok('error' in S.parseWage(v), v);
  assert.equal(I.expected(s, s.items[0], null).wage, I.expected(s, s.items[0]).wage, 'null is the origin’s wage');
  assert.equal(I.expected(s, s.items[0], 0).wage, 0);
  const op = (type, payload, op_id = C.uid()) => ({ op_id, type, payload, t: 1, sid: 's' });
  assert.deepEqual(C.withQueued([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [op('sale', { item_ids: ['a', 'c'] })]), [{ id: 'b' }]);
  assert.deepEqual(C.withQueued([{ id: 'a' }], [op('sale', { item_id: 'a' })]), [], 'one item, as sale reads p.item_id');
  const sc = op('scrap.buy', { w: 2.5, k: 21, price: 1 }, 'abcdef123456');
  assert.deepEqual(C.withQueued([{ id: 'a' }], [sc]), [{ id: 'ks-abcdef123456', name: 'كسر', w: 2.5, k: 21, origin: 'كسر', status: 'كسر', stamped: true, barcode: 'KSabcdef', note: '', ver: 1 }, { id: 'a' }]);
  assert.equal(C.withQueued([{ id: 'ks-abcdef123456', name: 'من الخادم' }], [sc]).length, 1, 'the server’s scrap item is not added twice');
});

// M3.4.1: السلة في الذاكرة (cart.ts، القرار 7) تُفرغ حين يتغيّر المتجر، فلا تنتقل قطع متجر إلى فاتورة متجر آخر.
test('the cart is kept for its store and emptied for another', () => {
  const K = require('../web/src/app/cart.ts');
  K.setCart('st-A', { ...S.emptyCart(), ids: ['x1'], ok: true });
  assert.deepEqual(K.getCart('st-A').ids, ['x1']);
  assert.deepEqual(K.getCart('st-B'), S.emptyCart(), 'another store starts empty');
  assert.deepEqual(K.getCart('st-A'), S.emptyCart(), 'and the first store’s cart is not kept for it');
});

// M3.4.2: الزبون في البيع وشكر واتساب كما waNum وtpl وfillT وquickSave وwaSend وwaThanks الحقيقية في public/mods1.js.
test('customers.ts does what waNum, tpl, quickSave, waSend and waThanks do', async () => {
  const W = require('../web/src/app/customers.ts');
  const dom = await oldApp(saved);
  for (const dial of [undefined, '971']) {
    ev(dom, `D.st=Object.assign({},D.st,{dial_code:${JSON.stringify(dial)}})`);
    const s = { st: dial ? { dial_code: dial } : {} };
    for (const p of ['', null, '07701234567', '7701234567', '009647701234567', '+964 770 123 4567', '9647701234567', '0501234567', '12345678901234567', 'abc']) {
      assert.equal(W.waNum(s, p), ev(dom, `waNum(${JSON.stringify(p)})`), JSON.stringify({ dial, p }));
    }
  }
  for (const t of ['', '{"thanks":"شكراً {الاسم} على {المبلغ} {مجهول}"}', 'not json']) {
    ev(dom, `D.st=Object.assign({},D.st,{tpl:${JSON.stringify(t)}})`);
    for (const k of ['thanks', 'offer', 'amanat_due']) assert.equal(W.tpl({ st: { tpl: t } }, k), ev(dom, `tpl('${k}')`), JSON.stringify({ t, k }));
  }
  const v = { 'الاسم': 'علي', 'المبلغ': '1,000 د.ع' };
  assert.equal(W.fillT('شكراً {الاسم} على {المبلغ} {مجهول}', v), ev(dom, `fillT('شكراً {الاسم} على {المبلغ} {مجهول}',${JSON.stringify(v)})`));
  // quickSave
  const s0 = saleState({ auth: { token: 't', store_id: 'st1', user: { name: 'المالك', role: 'owner' } }, cu: [{ id: 'cu-old', name: 'قديم', phone: '9647700000000', active: true }], st: { name: 'مجوهرات النور', dial_code: '964', currency: 'د.ع', manager_wa: '' } });
  oldSet(dom, s0);
  ev(dom, `D.cu=${JSON.stringify(s0.cu)};D.st=${JSON.stringify(s0.st)};D.auth.user.role='owner';D.auth.user.name='المالك'`);
  const oq = JSON.parse(ev(dom, "quickCu();$('#qn').value='  أم علي ';$('#qp').value='0770 111 2233';const n0=D.outbox.length;quickSave();JSON.stringify({op:D.outbox[D.outbox.length-1],au:D.auL[0],cu:D.cu[0],cuid:P_.cu,cn:P_.cn})"));
  const st1 = newStorage(s0), c = W.quickCustomer(st1, s0, '  أم علي ', '0770 111 2233'), n1 = C.load(st1);
  const op1 = n1.outbox.at(-1);
  assert.deepEqual([op1.type, { ...op1.payload, id: 'x' }], [oq.op.type, { ...oq.op.payload, id: 'x' }]);
  assert.deepEqual([n1.auL[0].type, n1.auL[0].det], [oq.au.type, oq.au.det]);
  assert.deepEqual({ ...n1.cu[0], id: 'x' }, { ...oq.cu, id: 'x' }, 'the customer on top, as quickSave adds it');
  assert.equal(c.id, op1.payload.id); assert.equal(oq.cn, 'أم علي');
  assert.equal(W.quickProblem(s0, '  ', ''), 'الاسم مطلوب');
  assert.equal(W.quickProblem(s0, 'ا'.repeat(81), ''), 'اسم الزبون مطلوب');
  assert.equal(W.quickProblem(s0, 'علي', '123'), 'رقم واتساب غير صالح (8 إلى 15 رقماً مع مفتاح الدولة)');
  assert.equal(W.quickProblem(s0, 'علي', ''), null, 'no number is fine');
  assert.throws(() => W.quickCustomer(newStorage(s0), s0, '', ''), /الاسم مطلوب/);
  // waThanks: the owner opens WhatsApp; a seller leaves it for the owner
  for (const role of ['owner', 'seller']) {
    const s = saleState({ auth: { token: 't', store_id: 'st1', user: { name: 'أحمد', role } }, cu: s0.cu, st: s0.st, wa: [] });
    oldSet(dom, s);
    ev(dom, `D.cu=${JSON.stringify(s.cu)};D.st=${JSON.stringify(s.st)};D.wa=[];D.auth.user.role='${role}';D.auth.user.name='أحمد';window.open=()=>{window.__wa=1}`);
    for (const no of ['S-2026-000042', null]) {
      const inv = { op_id: 'op-thx-1', no, cust_id: 'cu-old', total: 2476800, type: 'sale' };
      const old = JSON.parse(ev(dom, `window.__seen=window.__seen||new Set(D.outbox.map(o=>o.op_id));window.SHOWN=${JSON.stringify(inv)};waThanks();const ops=D.outbox.filter(o=>o.type.startsWith('wa.')&&!window.__seen?.has(o.op_id));window.__seen=new Set(D.outbox.map(o=>o.op_id));JSON.stringify({ops,au:D.auL.filter(a=>/واتساب/.test(a.type+a.det)).slice(0,ops.length),wa:D.wa[0]||null,toast:$('#toast').textContent})`));
      const st2 = newStorage(s), r = W.waThanks(st2, s, inv, no), n2 = C.load(st2);
      const strip = (o) => ({ ...o, payload: { ...o.payload, id: 'x' } });
      assert.deepEqual(n2.outbox.map((o) => [o.type, strip(o).payload]), old.ops.map((o) => [o.type, strip(o).payload]), role + ' ' + no);
      assert.deepEqual(n2.auL.slice(0, n2.outbox.length).map((a) => [a.type, a.det]).reverse().sort(), old.au.map((a) => [a.type, a.det]).sort());
      assert.equal(r.message, old.toast.trim());
      if (role === 'owner') { assert.deepEqual({ ...n2.wa[0], id: 'x', t: 0 }, { ...old.wa, id: 'x', t: 0 }); assert.equal(r.link, 'https://wa.me/9647700000000?text=' + encodeURIComponent(old.ops[0].payload.text)); }
      else { assert.equal(r.link, undefined); assert.equal(n2.wa.length, 0); }
      ev(dom, 'D.wa=[]');
    }
  }
  assert.deepEqual(W.activeCustomers({ cu: [{ id: 'a', active: false }, { id: 'b', active: 0 }, { id: 'c', active: 1 }, { id: 'd', active: true }, { id: 'e' }] }).map((c) => c.id), ['c', 'd', 'e'],
    'the server sends active as 0 or 1, and an inactive customer is not offered (custPick offers it)');
  const noPhone = saleState({ cu: [{ id: 'c2', name: 'بلا رقم', phone: '' }] });
  assert.deepEqual(W.waThanks(newStorage(noPhone), noPhone, { op_id: 'o', cust_id: 'c2', total: 1 }, null), { ok: false, message: 'لا يوجد رقم واتساب لهذا الزبون — أضفه من تبويب الزبائن' });
  assert.equal(W.waThanks(newStorage(noPhone), noPhone, { op_id: 'o', cust_id: 'gone', total: 1 }, null).message, 'الزبون غير موجود');
  dom.window.close();
});

// M3.9.0: شاشة الزبائن (customers.ts) كما cuSave وcul وcuWa وwaPrev وensure('cst') الحقيقية في public/mods1.js.
test('customers.ts saves as cuSave, lists as cul, suggests what cuWa and waPrev suggest, and reads /customers/stats as ensure()', async () => {
  const W = require('../web/src/app/customers.ts');
  const dom = await oldApp(saved);
  const cu = [{ id: 'cu-1', name: 'زينب عبد الله', phone: '9647902223141', id_no: 'ID-1', notes: 'قديم', active: true, has_img: true, token: 'tk1' }, { id: 'cu-2', name: 'حسين', phone: '', id_no: '', notes: '', active: true }];
  const s0 = saleState({ auth: { token: 't', store_id: 'st1', user: { name: 'المالك', role: 'owner' } }, cu, st: { name: 'مجوهرات النور', dial_code: '964', currency: 'د.ع' },
    am: [{ item_id: 'am-1', cust_id: 'cu-1', customer: 'زينب عبد الله', due: '2027-01-05' }] });
  s0.items = [...s0.items, { id: 'am-1', name: 'سوار', w: 24, k: 21, origin: 'تركي', status: 'أمانة' }];
  const fresh = () => { oldSet(dom, s0); ev(dom, `D.cu=${JSON.stringify(cu)};D.am=${JSON.stringify(s0.am)};D.items=${JSON.stringify(s0.items)};D.st=${JSON.stringify(s0.st)};D.auth.user.role='owner';D.auth.user.name='المالك'`); };
  const inputs = (f) => ev(dom, `for(const [k,v] of Object.entries(${JSON.stringify(f)})){let e=document.getElementById(k);if(!e){e=document.createElement('input');e.id=k;document.body.appendChild(e)}e.value=v}`);
  // cuSave: a new customer, an edit (with and without a new image)
  const cases = [
    { edit: null, img: null, f: { name: '  مصطفى جاسم ', phone: '0790 555 4433', id_no: ' B-7 ', notes: ' يحب الخفيف ' } },
    { edit: 'cu-1', img: null, f: { name: 'زينب', phone: '', id_no: '', notes: 'مقاس 14' } },
    { edit: 'cu-1', img: 'data:image/jpeg;base64,AAAA', f: { name: 'زينب', phone: '+964 790 222 3141', id_no: 'ID-2', notes: '' } },
  ];
  for (const k of cases) {
    fresh();
    inputs({ cun: k.f.name, cup: k.f.phone, cui: k.f.id_no, cuo: k.f.notes });
    const o = JSON.parse(ev(dom, `CU_={q:'',edit:${JSON.stringify(k.edit)},add:1,img:${JSON.stringify(k.img)}};cuSave();JSON.stringify({op:D.outbox[D.outbox.length-1],au:D.auL[0],cu:D.cu})`));
    const st = newStorage(s0), row = W.saveCustomer(st, s0, k.f, k.edit, k.img), n = C.load(st), op = n.outbox.at(-1);
    const idOf = (x) => (k.edit ? x : 'x');
    assert.deepEqual([op.type, { ...op.payload, id: idOf(op.payload.id) }], [o.op.type, { ...o.op.payload, id: idOf(o.op.payload.id) }], JSON.stringify(k));
    assert.deepEqual([n.auL[0].type, n.auL[0].det], [o.au.type, o.au.det]);
    // has_img: cuSave leaves null for a new customer without an image (!!img||(ex&&ex.has_img)), saveCustomer false
    assert.deepEqual(n.cu.map((c) => ({ ...c, has_img: !!c.has_img, id: c.id === row.id && !k.edit ? 'x' : c.id })), o.cu.map((c) => ({ ...c, has_img: !!c.has_img, id: c.id === o.op.payload.id && !k.edit ? 'x' : c.id })), 'the local rows as cuSave leaves them');
  }
  // refused before the queue with the server's messages (cuSave toasts shorter ones)
  for (const [f, img, msg] of [
    [{ name: ' ', phone: '', id_no: '', notes: '' }, null, 'اسم الزبون مطلوب'], [{ name: 'ا'.repeat(81), phone: '', id_no: '', notes: '' }, null, 'اسم الزبون مطلوب'],
    [{ name: 'علي', phone: '123', id_no: '', notes: '' }, null, 'رقم واتساب غير صالح (8 إلى 15 رقماً مع مفتاح الدولة)'], [{ name: 'علي', phone: 'abc', id_no: '', notes: '' }, null, 'رقم واتساب غير صالح (8 إلى 15 رقماً مع مفتاح الدولة)'],
    [{ name: 'علي', phone: '', id_no: '', notes: '' }, 'data:text/plain;base64,AA', 'صورة الهوية غير صالحة أو كبيرة'], [{ name: 'علي', phone: '', id_no: '', notes: '' }, 'data:image/jpeg;base64,' + 'A'.repeat(250000), 'صورة الهوية غير صالحة أو كبيرة'],
  ]) { assert.equal(W.cuProblem(s0, f, img), msg); assert.throws(() => W.saveCustomer(newStorage(s0), s0, f, null, img), new RegExp(msg.replace(/[()]/g, '\\$&'))); }
  assert.equal(W.cuProblem(s0, { name: 'ا'.repeat(80), phone: '', id_no: '', notes: '' }, 'data:image/jpeg;base64,' + 'A'.repeat(250000 - 23)), null, 'at the limits');
  // cul: the same customers for each search (active ones; the old list also shows active 0, which the new one does not)
  fresh();
  for (const q of ['', 'زين', '790222', 'حسين', 'ZZ', ' ']) {
    const old = JSON.parse(ev(dom, `CU_={q:${JSON.stringify(q)},edit:null,add:0,img:null};JSON.stringify(D.cu.filter(c=>c.active!==false&&(!CU_.q.trim().toLowerCase()||(c.name+' '+c.phone).toLowerCase().includes(CU_.q.trim().toLowerCase()))).map(c=>c.id))`));
    assert.deepEqual(W.customerRows(s0, q).map((c) => c.id), old, JSON.stringify(q));
    assert.ok(ev(dom, `cul()`).split('class="it"').length - 1 === old.length, 'cul shows the same rows');
  }
  // cuWa + waPrev: the kinds and the suggested text for each
  for (const id of ['cu-1', 'cu-2']) {
    fresh();
    ev(dom, `cuWa('${id}')`);
    const kinds = JSON.parse(ev(dom, "JSON.stringify([...document.querySelectorAll('#wk_k option')].map(o=>o.value))"));
    assert.deepEqual(W.waKinds(s0, id), kinds, id);
    for (const k of kinds) {
      const text = ev(dom, `$('#wk_k').value='${k}';waPrev();$('#wk_t').value`);
      assert.equal(W.waText(s0, cu.find((c) => c.id === id), k), text, id + ' ' + k);
    }
    ev(dom, 'closeM()');
  }
  dom.window.close();
  // ensure('cst','/customers/stats',60000): cst, _t_cst, _n_cst, _e_cst; again after 60 seconds; a refusal tried again after 8
  const calls = [], body = { stats: { 'cu-1': { n: 2, spent: 10, last_t: 5, pref_origin: 'تركي', pref_k: 21, avg_w: 3 } } };
  const api = async (m, p) => { calls.push(m + ' ' + p); if (calls.length === 4) throw new C.ApiError('غير مصرّح', 403, 'FORBIDDEN'); if (calls.length === 5) throw new C.ApiError('net', 0, '', true); return { body, next: null }; };
  const mk = (role, over = {}) => memStorage({ [C.KEY]: JSON.stringify({ ...C.defaults(), auth: { token: 't', store_id: 'st1', user: { name: 'م', role } }, ...over }) });
  const st = mk('owner');
  assert.equal(await W.pullStats(st, api, false, () => 1000), null);
  let x = C.load(st); assert.deepEqual([calls, x.cst, x._t_cst, x._n_cst, x._e_cst, W.statsOf(x)['cu-1'].n], [['GET /customers/stats'], body, 1000, null, '', 2]);
  await W.pullStats(st, api, false, () => 1000 + 59999); assert.equal(calls.length, 1, 'under 60 seconds');
  await W.pullStats(st, api, false, () => 61000); assert.equal(calls.length, 2, 'at 60 seconds');
  await W.pullStats(st, api, true, () => 61000); assert.equal(calls.length, 3, 'forced');
  assert.equal(await W.pullStats(st, api, true, () => 200000), 'غير مصرّح');
  x = C.load(st); assert.deepEqual([x._e_cst, x._t_cst, x.cst], ['غير مصرّح', 200000 - 60000 + 8000, body], 'refused: the last read kept, tried again after 8 seconds');
  await assert.rejects(W.pullStats(st, api, true, () => 300000), (e) => e.net);
  assert.equal(C.load(st)._e_cst, 'غير مصرّح', 'offline: the message stays');
  const n = calls.length;
  await W.pullStats(mk('accountant'), api, true); await W.pullStats(mk('owner', { auth: null }), api, true); assert.equal(calls.length, n, 'an accountant and no session read nothing');
  const sw = mk('seller');
  await W.pullStats(sw, async () => { C.update(sw, (y) => { y.auth = { ...y.auth, store_id: 'st2' }; }); return { body, next: null }; }, true);
  assert.equal(C.load(sw).cst, null, 'the store changed while it read: nothing written');
  // the words
  assert.deepEqual([0, 1, 2, 3, 10, 11, 103, 218].map(W.countText), ['لا زبائن', 'زبون واحد', 'زبونان', '3 زبائن', '10 زبائن', '11 زبوناً', '103 زبائن', '218 زبوناً']);
  assert.deepEqual([1, 2, 7, 30].map(W.invCount), ['فاتورة واحدة', 'فاتورتان', '7 فواتير', '30 فاتورة']);
  const now = new Date(2026, 11, 25, 9, 0).getTime(), at = (d, h = 20) => new Date(2026, 11, 25 - d, h, 0).getTime();
  assert.deepEqual([0, 1, 2, 3, 6, 7, 13, 14, 20, 21, 29, 30, 59].map((d) => W.ago(at(d), now)), ['اليوم', 'أمس', 'قبل يومين', 'قبل 3 أيام', 'قبل 6 أيام', 'قبل أسبوع', 'قبل أسبوع', 'قبل أسبوعين', 'قبل أسبوعين', 'قبل 3 أسابيع', 'قبل 3 أسابيع', 'قبل شهر', 'قبل شهر']);
  assert.equal(W.ago(at(60), now), new Date(at(60)).toLocaleDateString('en-GB'));
  assert.equal(W.ago(new Date(2026, 11, 25, 23, 59).getTime(), now), 'اليوم', 'later today by the device clock');
  assert.equal(W.ago(new Date(2026, 11, 24, 23, 0).getTime(), new Date(2026, 11, 25, 1, 0).getTime()), 'أمس', 'by the calendar day, not 24 hours');
  assert.equal(W.subLine(undefined), 'لا مشتريات مسجَّلة');
  assert.deepEqual([W.prefText({ pref_k: 21, pref_origin: 'تركي' }), W.prefText({ pref_k: null, pref_origin: 'تركي' }), W.prefText({ pref_k: 18, pref_origin: null }), W.prefText(null)], ['عيار 21 · تركي', 'تركي', 'عيار 18', '—']);
  assert.equal(W.invItems({ lines: [{ item: { name: 'قلادة', w: 10.5 } }, { item: { name: 'حلق', w: 2 } }] }), 'قلادة، حلق · 12.5 غ');
  assert.equal(W.invItems({ lines: [] }), '—');
  assert.equal(W.portalLink('https://x.example', 'tk'), 'https://x.example/c/tk');
});

// M3.9.1: رسائل واتساب (messages.ts) كما V.wa وwaOpen وwaMark وamSuggest الحقيقية في public/mods1.js.
test('messages.ts groups as V.wa, opens and marks as waOpen and waMark, and suggests what amSuggest suggests', async () => {
  const M = require('../web/src/app/messages.ts');
  const dom = await oldApp(saved);
  const now = Date.now(), ymd = (t) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const cu = [{ id: 'cu-1', name: 'زينب', phone: '9647902223141', active: true }];
  const wa = [
    ...Array.from({ length: 17 }, (_, i) => ({ id: 'ws' + i, t: now - i * 1000, cust_id: i % 2 ? 'cu-1' : null, phone: '96477000000' + String(i).padStart(2, '0'), text: 'مرسلة ' + i, kind: 'custom', ref: '', status: 'sent', by: 'م' })),
    { id: 'wp1', t: now, cust_id: 'cu-1', phone: '9647902223141', text: 'جاهزة', kind: 'thanks', ref: '', status: 'pending', by: 'علي' },
    { id: 'wo1', t: now, cust_id: null, phone: '9647705554433', text: 'فُتحت', kind: 'offer', ref: '', status: 'opened', by: 'م' },
    { id: 'wd1', t: now, phone: '9647705554433', text: 'أُهملت', kind: 'amanat_due', ref: 'am:am-2:amanat_due', status: 'dismissed', by: 'م' },
    { id: 'wx1', t: now, phone: '9647705554433', text: 'جُهّزت', kind: 'amanat_before', ref: 'am:am-3:amanat_before', status: 'pending', by: 'م' },
  ];
  const am = [
    { item_id: 'am-1', cust_id: 'cu-1', customer: 'زينب', phone: '9647902223141', due: ymd(now + 3 * 864e5) },
    { item_id: 'am-2', customer: 'أم علي', phone: '07701112233', due: ymd(now) },
    { item_id: 'am-3', customer: 'حسين', phone: '07701112234', due: ymd(now + 864e5) },
    { item_id: 'am-4', customer: 'بعيد', phone: '07701112235', due: ymd(now + 4 * 864e5) },
    { item_id: 'am-5', customer: 'متأخر', phone: '07701112236', due: ymd(now - 7 * 864e5) },
    { item_id: 'am-6', customer: 'متأخر قليلاً', phone: '07701112237', due: ymd(now - 2 * 864e5) },
  ];
  const s0 = saleState({ auth: { token: 't', store_id: 'st1', user: { name: 'المالك', role: 'owner' } }, cu, wa, am, st: { name: 'مجوهرات النور', dial_code: '964' } });
  s0.items = [...s0.items, ...am.map((a) => ({ id: a.item_id, name: 'أمانة ' + a.item_id, w: 1, k: 21, origin: 'تركي', status: 'أمانة' }))];
  const fresh = () => { oldSet(dom, s0); ev(dom, `D.cu=${JSON.stringify(cu)};D.wa=${JSON.stringify(wa)};D.am=${JSON.stringify(am)};D.items=${JSON.stringify(s0.items)};D.st=${JSON.stringify(s0.st)};D.auth.user.role='owner';window.open=(u)=>{window.__o=u};save()`); }; // save() merges the stored queue (GONE in core.js), so each case starts from an empty one
  fresh();
  const old = JSON.parse(ev(dom, "JSON.stringify({p:D.wa.filter(w=>w.status==='pending').map(w=>w.id),o:D.wa.filter(w=>w.status==='opened').map(w=>w.id),s:D.wa.filter(w=>w.status==='sent').slice(0,15).map(w=>w.id),sg:amSuggest().map(x=>[x.a.item_id,x.k,x.ref]),cn:D.wa.map(w=>(cust(w.cust_id)||{}).name||w.phone)})"));
  const g = M.waGroups(s0);
  assert.deepEqual([g.pending.map((w) => w.id), g.opened.map((w) => w.id), g.sent.map((w) => w.id)], [old.p, old.o, old.s], 'the groups and the last 15 sent');
  assert.deepEqual(wa.map((w) => M.nameOf(s0, w)), old.cn);
  assert.deepEqual(M.suggestions(s0, now).map((x) => [x.a.item_id, x.k, x.ref]), old.sg, 'amSuggest');
  assert.equal(old.sg.length, 4, 'am-1 (3 days), am-2 (dismissed: suggested again), am-5 (a week late), am-6 (late)');
  // waOpen and waMark
  for (const [id, act] of [['wp1', 'open'], ['wo1', 'open'], ['wo1', 'sent'], ['wp1', 'dismissed'], ['nope', 'sent']]) {
    fresh();
    const o = JSON.parse(ev(dom, `window.__o=null;var seen=new Set(D.outbox.map(x=>x.op_id)),a0=D.auL.length;${act === 'open' ? `waOpen('${id}')` : `waMark('${id}','${act}')`};JSON.stringify({ops:D.outbox.filter(x=>!seen.has(x.op_id)).map(x=>[x.type,x.payload]),au:D.auL.slice(0,D.auL.length-a0).map(a=>a.det),wa:D.wa.map(w=>w.status),link:window.__o})`));
    const st = newStorage(s0), link = act === 'open' ? M.openWa(st, s0, id) : (M.markWa(st, id, act), null), n = C.load(st);
    assert.deepEqual(n.outbox.map((x) => [x.type, x.payload]), o.ops, id + ' ' + act);
    assert.deepEqual(n.auL.slice(0, n.outbox.length).map((a) => a.det), o.au);
    assert.deepEqual(n.wa.map((w) => w.status), o.wa, 'the local statuses');
    assert.equal(link, o.link);
  }
  // «تجهيز وفتح واتساب» as amWa
  for (const id of ['am-1', 'am-5']) {
    fresh();
    const o = JSON.parse(ev(dom, `window.__o=null;var seen=new Set(D.outbox.map(x=>x.op_id));amWa('${id}');JSON.stringify({ops:D.outbox.filter(x=>!seen.has(x.op_id)).map(x=>[x.type,{...x.payload,id:'x'}]),link:window.__o})`));
    const st = newStorage(s0), a = M.suggestions(s0, now).find((x) => x.a.item_id === id).a, r = M.prepare(st, s0, a, now), n = C.load(st);
    assert.deepEqual(n.outbox.map((x) => [x.type, { ...x.payload, id: 'x' }]), o.ops, id);
    assert.equal(r.link, o.link);
  }
  assert.equal(M.openWa(newStorage(s0), s0, 'nope'), null, 'waOpen does nothing for a message that is not there');
  assert.equal(M.canSee({ auth: { user: { role: 'seller' } } }), false);
  dom.window.close();
});

// M3.9.2: الفروع (branches.ts) كما V.br وbrSave وbrTog وbrMove الحقيقية في public/mods1.js، والفرق المقصود في القيمة (القرار 4).
test('branches.ts counts and values as V.br (without the wage of an item with no price), and saves, toggles and moves as brSave, brTog and brMove', async () => {
  const B = require('../web/src/app/branches.ts');
  const dom = await oldApp(saved);
  const br = [{ id: 'main', name: 'الرئيسي', active: true }, { id: 'basra', name: 'البصرة', active: true }, { id: 'off', name: 'مغلق', active: false }];
  const s0 = saleState({ auth: { token: 't', store_id: 'st1', user: { name: 'المالك', role: 'owner' } }, br, brSel: 'basra', st: { name: 'x', currency: 'د.ع' } });
  s0.items = s0.items.map((i, n) => ({ ...i, branch: n % 3 === 1 ? 'basra' : n % 3 === 2 ? undefined : 'main' }));
  const fresh = (st) => { oldSet(dom, st); ev(dom, `D.items=${JSON.stringify(st.items)};D.br=${JSON.stringify(st.br)};D.brSel=${JSON.stringify(st.brSel)};D.auth.user.role='owner';save()`); };
  const oldBy = () => Object.fromEntries([...ev(dom, 'V.br()').matchAll(/<span class="tag">([^<]+)<\/span>.*?<div class="k">(\d+) قطعة · ([\d.]+) غ · قيمة ([\d,]+)/g)].map((m) => [m[1], [+m[2], +m[3], +m[4].replace(/,/g, '')]]));
  // all priced: the same numbers
  const priced = { ...s0, items: s0.items.filter((i) => I.expected(s0, i)) };
  fresh(priced);
  const by = B.worthBy(priced), ob = oldBy();
  const row = (b, k) => { const v = b[k] || { n: 0, w: 0, v: 0 }; return [v.n, +I.g(v.w), v.v]; };
  assert.deepEqual(br.map((b) => row(by, b.id)), br.map((b) => ob[b.id]), 'count, weight and value per branch, for every item and not the chosen branch only');
  assert.ok(by.main.n && by.basra.n);
  // an item with no price: counted and weighed, and its wage is not added (V.br adds it)
  const nop = { ...priced, items: [...priced.items, { id: 'it-np', name: 'بلا سعر', w: 3, k: 9, origin: 'تركي', status: 'جديد', stamped: true, barcode: 'NP', note: '', branch: 'main' }], wages: { ...priced.wages, 'تركي': { ...priced.wages['تركي'], 9: 2000 } } };
  fresh(nop);
  const by2 = B.worthBy(nop), ob2 = oldBy(), wageOld = ev(dom, "wage(D.items.find(i=>i.id==='it-np'))");
  assert.equal(by2.main.n, ob2.main[0]); assert.equal(by2.main.missing, 1); assert.ok(wageOld > 0);
  assert.equal(by2.main.v, ob2.main[2] - wageOld, 'the new value leaves out the wage of the item with no price');
  // brSave (new and existing), brTog, brMove
  const inputs = (f) => ev(dom, `for(const [k,v] of Object.entries(${JSON.stringify(f)})){let e=document.getElementById(k);if(!e){e=document.createElement('input');e.id=k;document.body.appendChild(e)}e.value=v}`);
  const run = (st, js, mine) => {
    fresh(st);
    const o = JSON.parse(ev(dom, `var seen=new Set(D.outbox.map(x=>x.op_id)),a0=D.auL.length;${js};JSON.stringify({ops:D.outbox.filter(x=>!seen.has(x.op_id)).map(x=>[x.type,x.payload]),au:D.auL.slice(0,D.auL.length-a0).map(a=>a.det),br:D.br,items:D.items.map(i=>[i.id,i.branch])})`));
    const ns = newStorage(st); mine(ns); const n = C.load(ns);
    assert.deepEqual(n.outbox.map((x) => [x.type, x.payload]), o.ops, js);
    assert.deepEqual(n.auL.slice(0, n.outbox.length).map((a) => a.det), o.au, js);
    assert.deepEqual(n.br, o.br, js); assert.deepEqual(n.items.map((i) => [i.id, i.branch ?? null]), o.items, js);
  };
  for (const [id, name] of [[' najaf ', ' النجف '], ['basra', 'البصرة الجديدة'], ['off', 'مغلق']]) { inputs({ bri: id, brn: name }); run(s0, 'brSave()', (ns) => B.saveBranch(ns, id, name)); }
  run(s0, "brTog('basra',false)", (ns) => B.toggleBranch(ns, s0, 'basra', false));
  run(s0, "brTog('off',true)", (ns) => B.toggleBranch(ns, s0, 'off', true));
  const it = s0.items.find((i) => i.branch === 'main' && i.status === 'جديد');
  inputs({ trit: it.id, trto: 'basra' }); run(s0, 'brMove()', (ns) => B.moveItem(ns, s0, it.id, 'basra'));
  // refused before the queue with the server's messages
  assert.equal(B.branchProblem('ب', 'x'), 'رمز الفرع حروف إنجليزية/أرقام (2–30)'); assert.equal(B.branchProblem('a', 'x'), 'رمز الفرع حروف إنجليزية/أرقام (2–30)');
  assert.equal(B.branchProblem('a'.repeat(31), 'x'), 'رمز الفرع حروف إنجليزية/أرقام (2–30)'); assert.equal(B.branchProblem('ab', 'x'), null); assert.equal(B.branchProblem('a'.repeat(30), 'ن'.repeat(60)), null);
  assert.equal(B.branchProblem('ab', ' '), 'اسم الفرع مطلوب'); assert.equal(B.branchProblem('ab', 'ن'.repeat(61)), 'اسم الفرع مطلوب');
  assert.throws(() => B.toggleBranch(newStorage(s0), s0, 'main', false), /لا يمكن تعطيل الفرع الرئيسي/);
  assert.throws(() => B.moveItem(newStorage(s0), s0, it.id, 'main'), /القطعة في هذا الفرع أصلاً/);
  assert.throws(() => B.moveItem(newStorage(s0), s0, it.id, 'off'), /الفرع غير موجود أو معطَّل/);
  assert.throws(() => B.moveItem(newStorage(s0), s0, 'nope', 'basra'), /القطعة غير موجودة/);
  const sold = { ...s0, items: s0.items.map((i) => (i.id === it.id ? { ...i, status: 'محجوز' } : i)) };
  assert.throws(() => B.moveItem(newStorage(sold), sold, it.id, 'basra'), /تُنقل القطع الجديدة والكسر فقط/);
  assert.ok(!B.movable(sold).some((i) => i.id === it.id), 'not offered');
  assert.deepEqual(B.movable(s0, 'gd000001').map((i) => i.id), [s0.items[0].id], 'search by barcode, any case');
  dom.window.close();
});

// M3.9.3: المراجعة (review.ts) كما V.rv وresolveCf وmoreCf الحقيقية في public/core.js، على الخادم الحقيقي.
test('review.ts lists as V.rv, removes as «تمت المراجعة», reads more as moreCf and resolves as resolveCf', async () => {
  const R = require('../web/src/app/review.ts');
  const dom = await oldApp(saved), s0 = JSON.parse(saved), sid = s0.auth.store_id, token = s0.auth.token;
  const st = db.prepare("INSERT INTO conflicts(store_id,op_id,reason,op,status,t) VALUES(?,?,?,?,'open',?)");
  db.exec('BEGIN'); for (let i = 0; i < 502; i++) st.run(sid, 'rv-op' + i, i % 2 ? 'ITEM_ALREADY_SOLD' : 'سبب ' + i, JSON.stringify({ type: i % 3 ? 'sale' : 'item.add' }), 1000 + i); db.exec('COMMIT');
  const now = Date.now();
  const rej = [{ t: now, type: 'بيع', status: 'conflict', msg: 'بيعت مسبقاً: قلادة' }, { t: now, type: 'customer.set', status: 'rejected', msg: 'رقم واتساب غير صالح' }, { t: now, type: 'بيع', status: 'conflict', msg: 'بيعت مسبقاً: قلادة' }];
  const sl = Array.from({ length: 30 }, (_, i) => ({ t: now - i, type: ['بيع', 'تحديث سعر', 'customer.set'][i % 3], status: ['applied', 'conflict', 'rejected'][i % 3], msg: i % 3 ? 'م' + i : '' }));
  ev(dom, `D.rej=${JSON.stringify(rej)};D.sl=${JSON.stringify(sl)};D.auth.user.role='owner';save()`);
  await ev(dom, 'refresh()');
  assert.ok(await until(() => ev(dom, 'D.cf.length===500&&!!D._n_cf')), 'the old app read the first page');
  const ns = newStorage({ ...s0, rej, sl }), api = C.createApi(nodeFetch, () => token, base);
  await C.pullState(ns, api);
  const rows = (dom2) => JSON.parse(ev(dom2, "JSON.stringify([...document.querySelectorAll('.it')].map(e=>e.textContent))"));
  ev(dom, "go('rv')");
  const html = rows(dom), n = C.load(ns);
  assert.deepEqual(n.cf.map((c) => c.id), JSON.parse(ev(dom, 'JSON.stringify(D.cf.map(c=>c.id))')), 'the same first page');
  assert.equal(n._n_cf, ev(dom, 'D._n_cf'));
  // what V.rv shows: the rejected with their tag and message, the conflicts with the old raw type, the last 25 of the log
  const mine = [
    ...R.rejOf(n).map((r) => r.type + ' ' + R.rejTag(r) + r.msg + 'تمت المراجعة'),
    ...R.cfOf(n).map((c) => String(c.op.type) + ' · ' + c.reason + new Date(c.t).toLocaleDateString('en-GB')),
    ...R.slOf(n).map((r) => R.slTag(r) + ' ' + r.type + (r.msg ? ' · ' + r.msg : '')),
  ];
  assert.equal(html.length, mine.length, 'as many rows');
  mine.forEach((m, i) => assert.ok(html[i].replace(/\s+/g, ' ').startsWith(m.replace(/\s+/g, ' ')), i + ': ' + html[i] + ' / ' + m));
  assert.equal(R.slOf(n).length, 25);
  assert.equal(R.cfType(n.cf[0]), 'إضافة مخزون', 'the new screen names the operation in Arabic (the deliberate difference)');
  // «تمت المراجعة» on the second of two equal rows: one removed, as D.rej.splice
  ev(dom, 'D.rej.splice(2,1);save()'); R.reviewed(ns, rej[2], 2);
  assert.deepEqual(C.load(ns).rej, JSON.parse(ev(dom, 'JSON.stringify(D.rej)')));
  R.reviewed(ns, { t: 1, type: 'x', status: 'rejected' }); assert.equal(C.load(ns).rej.length, 2, 'a row that is not there: nothing removed');
  const two = newStorage({ rej: [{ ...rej[0], msg: 'أ' }, { ...rej[0], msg: 'ب' }] }); R.reviewed(two, { ...rej[0], msg: 'ب' }); assert.deepEqual(C.load(two).rej.map((r) => r.msg), ['أ'], 'the row with its own message');
  const moved = newStorage({ rej: [rej[1], rej[0]] }); R.reviewed(moved, rej[0], 0); assert.deepEqual(C.load(moved).rej, [rej[1]], 'another tab moved the row: removed by its values');
  // «عرض المزيد»
  await ev(dom, 'moreCf()');
  assert.equal(await R.moreCf(ns, api), null);
  assert.deepEqual(C.load(ns).cf.map((c) => c.id), JSON.parse(ev(dom, 'JSON.stringify(D.cf.map(c=>c.id))')), 'the next page');
  assert.equal(C.load(ns).cf.length, 502); assert.equal(C.load(ns)._n_cf, null); assert.equal(ev(dom, 'D._n_cf'), null);
  assert.equal(await R.moreCf(ns, api), null, 'no next page: nothing to read');
  // «تمت المعالجة»: the old resolves one, the new another; the server has both resolved, and each reads again
  const [a, b] = C.load(ns).cf;
  await ev(dom, `resolveCf(${a.id})`);
  assert.equal(await R.resolve(ns, api, b.id), null);
  const notes = db.prepare('SELECT id,status,note,resolved_by FROM conflicts WHERE id IN (?,?) ORDER BY id').all(a.id, b.id);
  assert.deepEqual(notes.map((x) => [x.status, x.note, x.resolved_by]), [['resolved', 'تمت المراجعة', 'المالك'], ['resolved', 'تمت المراجعة', 'المالك']]);
  assert.equal(C.load(ns).cf.length, 500, 'read again: the first page of what is still open');
  assert.equal(await R.resolve(ns, async () => { throw new C.ApiError('غير موجود', 404, 'NOT_FOUND'); }, 1), 'غير موجود');
  assert.equal(await R.resolve(ns, async () => { throw new C.ApiError('net', 0, '', true); }, 1), 'يتطلب اتصالاً بالإنترنت');
  // roles
  const seller = { ...C.load(ns), auth: { ...s0.auth, user: { ...s0.auth.user, role: 'seller' } } };
  assert.deepEqual(R.cfOf(seller), [], 'no conflicts for the seller'); assert.equal(R.canSee(seller), true);
  assert.equal(R.canSee({ auth: { user: { role: 'accountant' } } }), false); assert.equal(R.canSee({ auth: null }), false);
  assert.deepEqual(['conflict', 'rejected', 'error', 'x'].map((status) => R.rejTag({ status })), ['تعارض', 'مرفوضة', 'مرفوضة', 'مرفوضة'], 'as V.rv: a conflict, and anything else refused');
  assert.deepEqual(['applied', 'conflict', 'rejected', 'error'].map((status) => R.slTag({ status })), ['نجحت', 'تعارض', 'فشلت', 'فشلت']);
  db.exec("UPDATE conflicts SET status='resolved' WHERE op_id LIKE 'rv-op%'");
  dom.window.close();
});

// M3.9.4: مفاتيح API (apikeys.ts) كما akNew وakRevoke وmoreOf('apik') الحقيقية في public/mods4.js وcore.js، على الخادم الحقيقي.
test('apikeys.ts creates, revokes and pages as akNew, akRevoke and moreOf, and checks the name as akNew and the server', async () => {
  const K = require('../web/src/app/apikeys.ts');
  const dom = await oldApp(saved), s0 = JSON.parse(saved), w = dom.window, sent = [];
  const real = w.fetch; w.fetch = (u, o) => { sent.push([String(u), (o && o.method) || 'GET', o && o.body ? JSON.parse(o.body) : null]); return real(u, o); };
  w.confirm = () => true;
  ev(dom, "D.auth.user.role='owner';go('api')");
  const mine = [], api0 = C.createApi(nodeFetch, () => s0.auth.token, base), api = async (m, p, b) => { mine.push([p, m, b ?? null]); return api0(m, p, b); };
  const oldReq = () => sent.filter((x) => x[0].includes('/apikeys')).map(([u, m, b]) => [u.replace(base, ''), m, b]);
  for (const [n, sc, t] of [['  نظام المحاسبة  ', 'read,pos', '1'], ['لوحة', 'pos', '0'], ['ن'.repeat(60), 'read', '0']]) {
    sent.length = 0; mine.length = 0;
    ev(dom, `$('#ak_n').value=${JSON.stringify(n)};$('#ak_s').value='${sc}';$('#ak_t').value='${t}'`);
    await ev(dom, 'akNew()');
    const o = oldReq().find((x) => x[1] === 'POST');
    const r = await K.createKey(api, { name: n, scopes: sc, sandbox: t === '1' });
    assert.deepEqual(mine[0], o, n);
    assert.match(r.key, t === '1' ? /^dhs_test_[0-9a-f]{40}$/ : /^dhs_live_[0-9a-f]{40}$/); assert.equal(r.note, 'احتفظ بالمفتاح الآن — لن يُعرض مرة أخرى.');
  }
  // the name: empty as akNew, and over 60 as the server, both before any request
  for (const n of ['', '   ', 'ن'.repeat(61)]) { mine.length = 0; assert.equal(await K.createKey(api, { name: n, scopes: 'read', sandbox: false }), 'اسم المفتاح مطلوب'); assert.equal(mine.length, 0, JSON.stringify(n)); }
  sent.length = 0; ev(dom, "$('#ak_n').value='   '"); await ev(dom, 'akNew()'); assert.equal(oldReq().filter((x) => x[1] === 'POST').length, 0, 'the old refuses the empty name too');
  const srvRefuses = await api0('POST', '/apikeys', { name: 'ن'.repeat(61), scopes: 'read', sandbox: false }).catch((e) => e.message); assert.equal(srvRefuses, 'اسم المفتاح مطلوب');
  // the list and revoke
  const l = await K.listKeys(api);
  ev(dom, "D._t_apik=0;ensure('apik','/apikeys',0,true)"); assert.ok(await until(() => ev(dom, 'D.apik&&D.apik.rows.length===6')));
  assert.equal(l.rows.length, 6); assert.deepEqual(l.rows, JSON.parse(ev(dom, 'JSON.stringify(D.apik.rows)')), 'the same rows, newest first');
  assert.ok(!JSON.stringify(l.rows).includes('key_hash') && l.rows.every((x) => x.prefix.length === 13));
  sent.length = 0; mine.length = 0; const id = l.rows[0].id;
  await ev(dom, `akRevoke('${id}')`); assert.equal(await K.revokeKey(api, l.rows[1].id), null);
  assert.deepEqual(mine[0].slice(0, 2).concat([Object.keys(mine[0][2])]), oldReq().find((x) => x[1] === 'POST').slice(0, 2).concat([Object.keys(oldReq().find((x) => x[1] === 'POST')[2])]), 'POST /apikeys/revoke {id}');
  const after = (await K.listKeys(api)).rows; assert.deepEqual(after.filter((x) => !x.active).map((x) => x.id).sort(), [id, l.rows[1].id].sort());
  assert.equal(await K.revokeKey(api, 'nope'), 'مفتاح غير موجود');
  // pages as moreOf('apik','/apikeys',['rows'])
  const st = db.prepare('INSERT INTO api_keys(id,store_id,name,prefix,key_hash,created_at) VALUES(?,?,?,?,?,?)');
  db.exec('BEGIN'); for (let i = 0; i < 200; i++) st.run('ck' + i, s0.auth.store_id, 'م ' + i, 'dhs_live_' + i, 'h' + i, 1000 + i); db.exec('COMMIT');
  ev(dom, "D._t_apik=0;ensure('apik','/apikeys',0,true)");
  assert.ok(await until(() => ev(dom, '!!D._n_apik&&D.apik.rows.length===200')));
  const p1 = await K.listKeys(api); assert.equal(p1.next, ev(dom, 'D._n_apik')); assert.equal(K.keysUrl(p1.next), JSON.parse(ev(dom, "JSON.stringify(withAfter('/apikeys',D._n_apik))")));
  await ev(dom, "moreOf('apik','/apikeys',['rows'])"); const p2 = await K.listKeys(api, p1.next);
  assert.deepEqual([...p1.rows, ...p2.rows].map((x) => x.id), JSON.parse(ev(dom, 'JSON.stringify(D.apik.rows.map(x=>x.id))'))); assert.equal(p2.next, null); assert.equal(K.keysUrl(null), '/apikeys');
  assert.equal(await K.listKeys(async () => { throw new C.ApiError('net', 0, '', true); }), 'يتطلب اتصالاً بالإنترنت');
  assert.equal(K.canSee({ auth: { user: { role: 'seller' } } }), false); assert.equal(K.canSee({ auth: { user: { role: 'owner' } } }), true); assert.equal(K.canSee({ auth: null }), false);
  assert.ok(K.docs('https://x.example').startsWith('curl https://x.example/api/v1/prices -H "x-api-key: dhs_live_…"'));
  db.exec("DELETE FROM api_keys WHERE id LIKE 'ck%'");
  dom.window.close();
});

// M3.9.5: الاستيراد (import.ts) كما csvParse وimRead وimGo الحقيقية في public/mods1.js.
test('import.ts parses as csvParse, checks each line as imRead with its messages, and queues as imGo', async () => {
  const M = require('../web/src/app/import.ts');
  const dom = await oldApp(saved);
  const orgs = [{ name: 'تركي', active: true }, { name: 'إماراتي', active: true }, { name: 'قديم', active: false }];
  const s0 = saleState({ auth: { token: 't', store_id: 'st1', user: { name: 'المالك', role: 'owner' } }, orgs, myBr: 'basra', st: { name: 'x', dial_code: '964' } });
  const fresh = () => { oldSet(dom, s0); ev(dom, `D.orgs=${JSON.stringify(orgs)};D.myBr='basra';D.cu=[];D.st=${JSON.stringify(s0.st)};D.auth.user.role='owner';save()`); };
  // csvParse on its own
  const texts = ['\ufeffa,b,c\r\n1,"x, ""y""",3\n\n;\t\n4;5\t6\r\n"multi\nline",z', 'only', '', '"open', 'a,b\r\r\nc,d,', ' , \n x , '];
  for (const t of texts) assert.deepEqual(M.csvParse(t), JSON.parse(ev(dom, `JSON.stringify(csvParse(${JSON.stringify(t)}))`)), JSON.stringify(t));
  for (const v of ['نعم', 'YES', ' y ', '1', 'True', 'موسوم', 'لا', '', 'no', 'نعم نعم', 0, null]) assert.equal(M.yes(v), ev(dom, `yes(${JSON.stringify(v)})`), String(v));
  const files = {
    inv: '\ufeffالاسم,الوزن,العيار,المنشأ,موسوم,باركود\r\nخاتم,5.3,21,تركي,نعم,\r\n"سوار ""ذهبي"", كبير",12.25,18,إماراتي,لا,BC-1\n,3,21,تركي,نعم,\nقلادة,0,21,تركي,,\nقلادة,abc,21,تركي,,\nحلق,2,19,تركي,,\nحلق,2,21,هندي,,\nحلق,2,21,قديم,,\nطقم;46.3;22;تركي;yes;X9\nخرزة\t1e1\t24\tتركي\t1\t\n  حزام , 7.5 , 21 , تركي , نعم ,  BZ  \n\n',
    cu: 'الاسم,واتساب,الهوية,ملاحظات\nأحمد علي,07701234567,,يفضل الإماراتي\n,0770,,\nسارة,123,,\nليلى,,A123,"ملاحظة, طويلة"\nحسين,00964 770 111 2233,,\nمريم,9647701112233,ب7,\n  نور , 0770 222 3344 ,  ج9 , ملاحظة  \n',
  };
  for (const kind of ['inv', 'cu']) {
    fresh();
    await ev(dom, `new Promise(r=>{const f=new File([${JSON.stringify(files[kind])}],'x.csv');const o=render;render=()=>{render=o;r()};imRead('${kind}',{files:[f]})})`);
    const old = JSON.parse(ev(dom, `JSON.stringify(IM_['${kind}'])`)), mine = M.readRows(s0, kind, files[kind]);
    const noId = (r) => r.map(({ id, ...x }) => x);
    assert.deepEqual(noId(mine.rows), noId(old.rows), kind + ': the rows');
    assert.deepEqual(mine.errs, old.errs, kind + ': the messages');
    assert.equal(M.summary(mine), ev(dom, `(()=>{const d=IM_['${kind}'];return d.rows.length+' سجل صالح'+(d.errs.length?' · '+d.errs.length+' خطأ':'')})()`));
    assert.ok(mine.rows.length >= 3 && mine.errs.length >= 2);
    // imGo
    const ids = old.rows.map((x) => x.id); const rows = mine.rows.map((x, i) => ({ ...x, id: ids[i] }));
    const o = JSON.parse(ev(dom, `var seen=new Set(D.outbox.map(x=>x.op_id)),a0=D.auL.length;imGo('${kind}');JSON.stringify({ops:D.outbox.filter(x=>!seen.has(x.op_id)).map(x=>[x.type,x.payload]),au:D.auL.slice(0,D.auL.length-a0).map(a=>[a.type,a.det]),items:D.items.slice(0,${old.rows.length}),cu:D.cu.slice(0,${old.rows.length}),im:IM_['${kind}']})`));
    const ns = newStorage(s0); assert.equal(M.importRows(ns, kind, rows), rows.length); const n = C.load(ns);
    assert.deepEqual(n.outbox.map((x) => [x.type, x.payload]), o.ops, kind + ': the queue');
    assert.deepEqual(n.auL.slice(0, n.outbox.length).map((a) => [a.type, a.det]), o.au, kind + ': the device log');
    assert.deepEqual(kind === 'inv' ? n.items.slice(0, rows.length) : n.cu.slice(0, rows.length), kind === 'inv' ? o.items : o.cu, kind + ': added at the top');
    assert.equal(o.im, null); assert.equal(M.done(rows.length), `أُضيفت ${rows.length} سجل إلى الطابور وتُزامَن تلقائياً`);
  }
  assert.equal(M.importRows(newStorage(s0), 'inv', []), 0);
  // what the server refuses, refused before the queue with the old messages (the deliberate difference)
  const extra = M.readRows(s0, 'inv', 'h\n' + 'ن'.repeat(81) + ',1,21,تركي\nثقيل,100001,21,تركي\nحد,100000,21,تركي\nكسر,1,21,كسر\n');
  assert.deepEqual(extra.errs, ['سطر 2: الاسم/الوزن غير صالح', 'سطر 3: الاسم/الوزن غير صالح', 'سطر 5: منشأ غير معرَّف (كسر)']); assert.equal(extra.rows.length, 1);
  const withScrap = M.readRows({ ...s0, orgs: [...orgs, { name: 'كسر', active: true }] }, 'inv', 'h\nكسر,1,21,كسر\n'); assert.deepEqual(withScrap.errs, ['سطر 2: منشأ غير معرَّف (كسر)']);
  assert.deepEqual(M.readRows(s0, 'cu', 'h\n' + 'ن'.repeat(81) + ',\n' + 'ن'.repeat(80) + ',\n').errs, ['سطر 2: الاسم مطلوب']);
  assert.deepEqual(M.readRows(s0, 'inv', 'h\nقصير,2\n').errs, ['سطر 2: عيار غير معتمد ()'], 'a short line names nothing (the old writes undefined)');
  assert.deepEqual(M.readRows({ ...s0, orgs: [] }, 'inv', 'h\nخاتم,1,21,تركي\nخاتم,1,21,هندي\n').errs, ['سطر 3: منشأ غير معرَّف (هندي)'], 'no origins: the priced ones, as actOrg');
  assert.equal(M.canSee({ auth: { user: { role: 'seller' } } }), false); assert.equal(M.canSee({ auth: { user: { role: 'owner' } } }), true);
  dom.window.close();
});

// M3.9.6: محاكاة الانقطاع (web/src/client/sim.ts) كـ sim في core.js: كل طلب خطأ net قبل أن يُرسَل، ولا شيء في التخزين.
test('sim.ts: while on, every request is a net error before it is sent, as api() with sim in core.js, and nothing is stored', async () => {
  const seen = [], f = async (u) => { seen.push(u); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: 1 }) }; };
  const api = C.createApi(f, () => 't', 'http://x');
  const calls = []; const off = C.onSim(() => calls.push(C.simulating()));
  assert.equal(C.simulating(), false, 'off at the start, as a reload');
  assert.deepEqual((await api('GET', '/a')).body, { ok: 1 });
  C.setSim(true); C.setSim(true);
  await assert.rejects(api('POST', '/sync', { ops: [] }), (e) => e instanceof C.ApiError && e.net && e.status === 0);
  await assert.rejects(api('GET', '/state'), (e) => e.net);
  assert.deepEqual(seen, ['http://x/a'], 'nothing leaves while it is on');
  const st = memStorage(); C.update(st, () => {}); assert.ok(!/sim/i.test(st.getItem(C.KEY)), 'not in the stored state');
  C.setSim(false);
  assert.deepEqual((await api('GET', '/b')).body, { ok: 1 }); assert.deepEqual(seen, ['http://x/a', 'http://x/b']);
  assert.deepEqual(calls, [true, false], 'told once for each change');
  off(); C.setSim(true); C.setSim(false); assert.deepEqual(calls, [true, false], 'no word after it is cancelled');
  // the old interface keeps its own: its sim is a variable of its page, and the new one's never reaches it
  const dom = await oldApp(saved); C.setSim(true);
  assert.equal(ev(dom, 'sim'), false); ev(dom, 'toggleSim()'); assert.equal(ev(dom, 'sim'), true); assert.ok(!/"sim"/.test(dom.window.localStorage.getItem(C.KEY)), 'the old does not store it either');
  C.setSim(false); dom.window.close();
});

// M3.4b.0: the home and treasury numbers (web/src/app/home.ts) against V.home, V.tr and homeExtra in the real old interface.
const H = require('../web/src/app/home.ts');
const homeState = () => {
  const now = Date.now(), d = (n) => { const x = new Date(now + n * 864e5); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); };
  const items = [
    { id: 'h-1', name: 'خاتم', w: 4.6, k: 21, origin: 'تركي', status: 'جديد', stamped: true, barcode: 'H1', branch: 'main' },
    { id: 'h-2', name: 'سوار', w: 12.25, k: 21, origin: 'عراقي', status: 'محجوزة', stamped: false, barcode: 'H2', branch: 'main' },
    { id: 'h-3', name: 'طقم', w: 46.3, k: 22, origin: 'تركي', status: 'عند الورشة', stamped: true, barcode: 'H3', branch: 'b2' },
    { id: 'h-4', name: 'كسر', w: 3, k: 18, origin: 'كسر', status: 'كسر', stamped: true, barcode: 'H4', branch: 'main' },
    { id: 'h-5', name: 'سلسلة أمانة', w: 7, k: 21, origin: 'غير محدد', status: 'أمانة', stamped: true, barcode: 'H5', branch: 'main' },
    { id: 'h-6', name: 'حلق', w: 2.5, k: 18, origin: 'عراقي', status: 'جديد', stamped: false, barcode: 'H6', branch: 'b2' },
    { id: 'h-7', name: 'مسلَّمة', w: 9, k: 21, origin: 'تركي', status: 'مُسلَّمة', stamped: false, barcode: 'H7', branch: 'main' },
    { id: 'h-8', name: 'محبس', w: 6.4, k: 24, origin: 'إماراتي', status: 'جديد', stamped: true, barcode: 'H8', branch: 'main' },
  ];
  const inv = (no, type, t, total, pay) => ({ op_id: 'op-' + no, no, type, t, by: 'المالك', lines: [], total, pay });
  // "today's" invoices some seconds before now, but never before the device's midnight: the home screen counts the device's local day
  // (ymd in web/src/app/format.ts, as the old app), so a run in the first two minutes of a day must not push them into yesterday
  const midnight = new Date(now).setHours(0, 0, 0, 0), today = (ago) => Math.max(midnight, now - ago);
  return {
    items, brSel: '', prices: { 18: 98000, 21: 121000, 22: 127333, 24: 141000 }, ptk: {}, pt: 0,
    wages: { 'تركي': { 21: 7500, 22: 7000 }, 'عراقي': { 21: 4333, 18: 5000 }, 'إماراتي': { 24: 3000 } },
    st: { name: 'x', stamp_fee: 2500, price_source: 'manual' },
    invS: [inv('S-1', 'sale', today(60e3), 1250000, 'cash'), inv('S-2', 'sale', today(120e3), 990500, 'card'), inv('KS-1', 'scrap', today(30e3), 300000, 'cash'), inv('S-0', 'sale', now - 2 * 864e5, 777000, 'cash')],
    invL: [{ ...inv(null, 'sale', today(10e3), 51000, 'cash'), op_id: 'op-local' }],
    am: [{ item_id: 'h-5', customer: 'أم علي', due: d(-2) }, { item_id: 'h-5', customer: 'حسين', due: d(0) }, { item_id: 'h-5', customer: 'زينب', due: d(2) }, { item_id: 'h-5', customer: 'سلمى', due: d(-9) }],
    wa: [{ id: 'w1', status: 'pending', ref: 'x' }, { id: 'w2', status: 'opened', ref: 'am:h-5:amanat_due' }], rej: [{ t: 1 }, { t: 2 }],
  };
};
test('home.ts sums what V.home and V.tr show, and lists what homeExtra lists', async () => {
  const dom = await oldApp(saved), x = homeState();
  const put = (o) => ev(dom, `Object.assign(D,${JSON.stringify(o)})`);
  put(x);
  const text = (html) => { const el = dom.window.document.createElement('div'); el.innerHTML = html; return el.textContent; };
  const fm = (n) => Math.round(n).toLocaleString('en-US');
  const home = text(ev(dom, 'V.home()')), s = { ...x, auth: JSON.parse(saved).auth };
  // all carats priced here: the treasury, today's sales, the amanat due and the unstamped pieces as V.home shows them
  const tr = H.treasury(s);
  assert.ok(home.includes(`${I.g(tr.w)} غرام · ${I.mq(s, tr.w)} مثقال`) && home.includes(fm(tr.total) + ' د.ع') && home.includes(`معدن ${fm(tr.metal)} · مصنعية ${fm(tr.wage)}`), 'the treasury: ' + home);
  assert.deepEqual([tr.n, tr.missing], [6, 0], 'owned: new, reserved, at the workshop and scrap; not the amanah or the delivered piece');
  const sa = H.salesToday(s);
  assert.ok(home.includes(`مبيعات اليوم${fm(sa.total)} د.ع${sa.n} فاتورة`), 'sales today: ' + home);
  assert.deepEqual(sa, { n: 3, total: 1250000 + 990500 + 51000, card: 1 }, 'today’s sales, local ones too; not the scrap or an older day');
  const due = H.dueAmanat(s);
  assert.ok(home.includes(`${due.length} ⚠من أصل ${x.am.length} أمانة`), 'the amanat due');
  assert.deepEqual(due.map((a) => [a.customer, a.late, a.name, a.w]), [['أم علي', 2, 'سلسلة أمانة', 7], ['حسين', 0, 'سلسلة أمانة', 7], ['سلمى', 9, 'سلسلة أمانة', 7]]);
  assert.ok(home.includes(`قطع غير موسومة${H.unstamped(s)} ⚠`)); assert.equal(H.unstamped(s), 3, 'every piece on the device, as IT(), the delivered one too');
  // V.tr: both tables, row for row
  const rows = (html, title) => { const el = dom.window.document.createElement('div'); el.innerHTML = html; const card = [...el.querySelectorAll('.card')].find((c) => c.querySelector('h3')?.textContent === title); return [...card.querySelectorAll('tr')].slice(1).map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent)); };
  const trHtml = ev(dom, 'V.tr()');
  for (const [key, title] of [['k', 'حسب العيار'], ['origin', 'حسب المنشأ']]) {
    assert.deepEqual(H.treasuryBy(s, key).map((a) => [(key === 'k' ? 'عيار ' : '') + a.key, String(a.n), I.g(a.w), I.mq(s, a.w), fm(a.metal), fm(a.wage), fm(a.total)]), rows(trHtml, title), title);
  }
  // one branch, as IT()
  put({ brSel: 'b2' }); const b2 = { ...s, brSel: 'b2' };
  assert.ok(text(ev(dom, 'V.home()')).includes(`معدن ${fm(H.treasury(b2).metal)} · مصنعية ${fm(H.treasury(b2).wage)}`)); assert.equal(H.treasury(b2).n, 2); put({ brSel: '' });
  // a carat with no price: the old app adds its wage alone, home.ts leaves the piece out of the value (decision 1) and counts it
  put({ prices: { 18: 98000, 21: 121000, 24: 141000 } }); const np = { ...s, prices: { 18: 98000, 21: 121000, 24: 141000 } };
  const oldNp = text(ev(dom, 'V.home()')), t2 = H.treasury(np), w22 = Math.round(7000 * 46.3 / 5);
  assert.ok(/قطع بعيارات بلا سعر لا تُحتسب قيمتها/.test(oldNp)); assert.equal(t2.missing, 1);
  assert.ok(oldNp.includes(`مصنعية ${fm(t2.wage + w22)}`), 'the old wage still has the unpriced piece in it'); assert.equal(t2.w, tr.w, 'its grams still count');
  put({ prices: x.prices });
  // homeExtra and the review line
  const extra = (o) => { put(o); return text(ev(dom, 'homeExtra()')); };
  const nd = (o) => H.needs({ ...s, ...o }).map((n) => n.text);
  let e = extra({ st: { ...x.st, price_source: 'iqwealth', iqw_status: { pending: true } } });
  assert.ok(e.includes(nd({ st: { ...x.st, price_source: 'iqwealth', iqw_status: { pending: true } } })[0]), 'IQWealth waiting for approval');
  const fail = { ...x.st, price_source: 'iqwealth', iqw_status: { ok: false, msg: 'مهلة الاتصال' } };
  e = extra({ st: fail }); assert.ok(e.includes(nd({ st: fail })[0]), 'the fetch failed, with its message');
  assert.equal(H.waPending(s), ev(dom, 'waPend()')); assert.equal(H.amSuggestions(s), ev(dom, 'amSuggest().length'));
  { const now = Date.now(), d = (n) => { const q = new Date(now + n * 864e5); return q.getFullYear() + '-' + String(q.getMonth() + 1).padStart(2, '0') + '-' + String(q.getDate()).padStart(2, '0'); };
    for (const n of [-30, -8, -7, -6, -1, 0, 1, 2, 3, 4, 10]) assert.equal(H.amStage(d(n)), ev(dom, `amStage(${JSON.stringify(d(n))})`), 'amStage ' + n);
    const am = [-8, -7, -1, 0, 1, 3, 4].map((n, i) => ({ item_id: 'h-5' + i, customer: 'ز' + i, due: d(n) })), wa = [{ ref: 'am:h-50:amanat_late', status: 'dismissed' }, { ref: 'am:h-53:amanat_due', status: 'sent' }, { ref: 'am:h-55:amanat_before', status: 'opened' }];
    put({ am, wa }); assert.equal(H.amSuggestions({ ...s, am, wa }), ev(dom, 'amSuggest().length')); assert.equal(H.amSuggestions({ ...s, am, wa }), 4, 'a dismissed one is suggested again'); put({ am: x.am, wa: x.wa }); }
  assert.ok(e.includes(`${H.waPending(s)} رسالة واتساب جاهزة للإرسال · ${H.amSuggestions(s)} تذكير أمانة مقترح`), 'WhatsApp and reminders: ' + e);
  assert.ok(nd({}).includes(`${H.waPending(s)} رسالة واتساب جاهزة للإرسال · ${H.amSuggestions(s)} تذكير أمانة مقترح`));
  assert.equal(e.includes('اليوم الأحد'), new Date().getDay() === 0, 'Sunday’s report, as the old app');
  assert.equal(H.needs(s, new Date('2026-12-27T12:00:00').getTime()).some((n) => n.to === '/analytics'), true, 'Sunday: to the analytics, M3.7b.4');
  assert.equal(H.needs(s, new Date('2026-12-28T12:00:00').getTime()).some((n) => n.to === '/analytics'), false, 'not Monday');
  assert.ok(text(ev(dom, 'V.home()')).includes(`${x.rej.length} عملية رُفضت أو تعارضت عند المزامنة`)); assert.ok(nd({}).includes(`${x.rej.length} عملية رُفضت أو تعارضت عند المزامنة`));
  dom.window.close();
});
test('needs(): its lines, tones and links by role; the price alert; the latest invoices', () => {
  const x = homeState(), owner = { ...x, auth: { user: { role: 'owner' } } }, acc = { ...x, auth: { user: { role: 'accountant' } } }, sel = { ...x, auth: { user: { role: 'seller' } } };
  assert.deepEqual(H.needs(owner).filter((n) => n.to === '/amanat').map((n) => [n.text, n.tag, n.tone]), [
    ['أمانة أم علي · سلسلة أمانة 7 غ', 'متأخرة يومين', 'bad'], ['أمانة حسين · سلسلة أمانة 7 غ', 'مستحقة اليوم', 'warn'], ['أمانة سلمى · سلسلة أمانة 7 غ', 'متأخرة 9 أيام', 'bad']]);
  assert.deepEqual(H.needs(owner).find((n) => n.to === '/inventory?f=unstamped'), { text: '3 قطع بانتظار الوسم', tag: 'عرض', tone: 'warn', to: '/inventory?f=unstamped' });
  assert.ok(H.needs(acc).filter((n) => /رُفضت/.test(n.text)).every((n) => n.to === null), 'no link the accountant cannot open');
  assert.deepEqual(H.needs(acc).filter((n) => /^أمانة/.test(n.text)).map((n) => n.to), ['/amanat', '/amanat', '/amanat'], 'the amanat screen, which the accountant reads (M3.5.4)');
  for (const r of [acc, sel]) for (const iqw of [{}, { pending: true }, { ok: false, msg: 'خطأ' }]) {
    const st = { ...x.st, price_source: 'iqwealth', iqw_status: iqw };
    assert.ok(!H.needs({ ...r, st }, new Date('2026-12-27T12:00:00').getTime()).some((n) => n.to === '/messages' || n.to === '/analytics' || n.to === '/price-source'), 'homeExtra is the owner’s');
  }
  assert.ok(!H.needs({ ...owner, st: { ...x.st, iqw_status: { ok: false, msg: 'خطأ' } } }).some((n) => n.to === '/price-source'), 'a failed fetch is shown only when IQWealth is the source');
  const ago = (n) => { const q = new Date(Date.now() - n * 864e5); return q.getFullYear() + '-' + String(q.getMonth() + 1).padStart(2, '0') + '-' + String(q.getDate()).padStart(2, '0'); };
  assert.deepEqual(H.needs({ ...owner, am: [10, 11, 1].map((n) => ({ item_id: 'h-5', customer: 'ع', due: ago(n) })) }).filter((n) => n.to === '/amanat').map((n) => n.tag), ['متأخرة 10 أيام', 'متأخرة 11 يوماً', 'متأخرة يوماً']);
  assert.ok(H.needs(sel).some((n) => n.to === '/amanat') && H.needs(sel).some((n) => n.to === '/review'));
  assert.deepEqual(H.needs({ ...owner, rej: [], am: [], wa: [], items: [] }, new Date('2026-12-28T12:00:00').getTime()), [], 'nothing waits');
  assert.equal(H.needs({ ...owner, items: x.items.slice(0, 2) }).find((n) => /بانتظار الوسم/.test(n.text)).text, 'قطعة واحدة بانتظار الوسم');
  assert.equal(H.needs({ ...owner, items: [x.items[1], x.items[5]] }).find((n) => /بانتظار الوسم/.test(n.text)).text, 'قطعتان بانتظار الوسم');
  const one = { ...owner, items: [x.items[1]], am: [{ item_id: 'h-9', customer: 'علي', due: '2000-01-01' }] };
  assert.equal(H.needs(one).find((n) => /بانتظار الوسم/.test(n.text)).text, 'قطعة واحدة بانتظار الوسم');
  assert.equal(H.needs(one).find((n) => /^أمانة علي/.test(n.text)).text, 'أمانة علي', 'an amanah whose item is not on this device');
  assert.ok(/^متأخرة \d+ يوماً$/.test(H.needs(one).find((n) => /^أمانة علي/.test(n.text)).tag));
  const today = Date.now();
  assert.equal(H.priceAlert({ prices: { 18: 1, 21: 1 }, ptk: {} }), 'missing');
  assert.equal(H.priceAlert({ prices: { 18: 1, 21: 1, 24: 1 }, ptk: { 18: today, 21: today } }), 'stale');
  assert.equal(H.priceAlert({ prices: { 18: 1, 21: 1, 24: 1 }, ptk: { 18: today, 21: today, 24: today } }), null);
  assert.deepEqual(H.recentInvoices(x, 3).map((v) => v.op_id), ['op-local', 'op-KS-1', 'op-S-1'], 'the newest first, local ones too');
  assert.equal(H.recentInvoices(x).length, 5);
});

// M3.5.0 (خطة M3.5، القرارات 1 إلى 5): أساس الأمانات. الاستلام والتسليم كما amAdd وamRet الحقيقيتين في core.js (الحمولة والوصف والقطعة
// والأمانة المحلية)، والمجموعات بتاريخ الجهاز، وما يرفضه الخادم يُرفض قبل الطابور برسالته، والمعلّقة تبقى في pullState.
const AM = require('../web/src/app/amanat.ts');
test('addAmanah() and returnAmanah() queue and show what amAdd() and amRet() do', async () => {
  const dom = await oldApp(saved);
  const s = saleState({ am: [{ item_id: 'am-old1', customer: 'أبو حسن', phone: '0770', reason: 'إصلاح', due: '2030-01-05', has_sig: false, t: 1 }] });
  s.items.push({ id: 'am-old1', name: 'سلسلة', w: 7, k: 21, origin: 'غير محدد', status: 'أمانة', stamped: true, barcode: 'AMold1', note: 'أمانة لدى الزبون أبو حسن' });
  oldSet(dom, s); ev(dom, `D.am=${JSON.stringify(s.am)};D.cu=[{id:'cu-7',name:'زينب',phone:'0790',active:1}];window.confirm=()=>true`);
  const forms = [
    { customer: '  علي حسن ', phone: ' 0770 456 ', name: '  محبس ', w: '7.8', k: 18, reason: 'إصلاح', due: '2030-01-02' },
    { customer: 'زينب', phone: '', name: '   ', w: '24', k: 21, reason: 'أخرى', due: '2029-12-30', cust_id: 'cu-7' },
    { customer: 'سارة', phone: '0781', name: 'حلق', w: '2.456', k: 21, reason: 'ضمان', due: '2030-01-05' }, // the weight in the description as g()
  ];
  for (const f of forms) {
    ev(dom, "go('am');AM_.open=1;render()");
    const old = JSON.parse(ev(dom, `(()=>{const v=${JSON.stringify(f)};$('#amc').value=v.customer;$('#amp').value=v.phone;$('#amn').value=v.name;$('#amw').value=v.w;$('#amk').value=String(v.k);$('#amr').value=v.reason;$('#amd').value=v.due;if($('#amcu'))$('#amcu').value=v.cust_id||'';
      const n0=D.outbox.length;amAdd();const op=D.outbox[D.outbox.length-1];return JSON.stringify({added:D.outbox.length-n0,types:D.outbox.map(o=>o.type),op,au:D.auL[0],item:D.items[0],am:D.am})})()`));
    assert.equal(old.op.payload.customer, f.customer.trim(), 'the old app queued it: ' + JSON.stringify(f));
    const storage = newStorage({ ...s, am: s.am.slice(), items: s.items.slice() }), p = AM.addAmanah(storage, { ...f, signature: null }), after = C.load(storage);
    const op = after.outbox[after.outbox.length - 1], swap = (x, from, to) => JSON.parse(JSON.stringify(x).split(from).join(to));
    const oid = old.op.payload.item_id;
    assert.deepEqual([op.type, swap(op.payload, p.item_id, oid)], [old.op.type, old.op.payload], 'the payload as amAdd: ' + JSON.stringify(f));
    assert.deepEqual([after.auL[0].type, after.auL[0].det], [old.au.type, old.au.det], 'the description');
    const { barcode: nb, ...ni } = after.items[0], { barcode: ob, ...oi } = old.item;
    assert.deepEqual(swap(ni, p.item_id, oid), oi, 'the amanah item as amAdd unshifts it');
    assert.deepEqual([nb, ob], ['AM' + p.item_id.slice(-6), 'AM' + oid.slice(-6)], 'its barcode: AM and the last six characters of its id');
    assert.deepEqual(swap(after.am.map(({ t, cust_id, ...a }) => a), p.item_id, oid), old.am.map(({ t, cust_id, ...a }) => a), 'the amanat sorted by due date, as amAdd sorts them');
    assert.equal(after.am.find((a) => a.item_id === p.item_id).cust_id, f.cust_id || null, 'and the saved customer, which D.am leaves out (review of #247)');
    ev(dom, `D.items=${JSON.stringify(s.items)};D.am=${JSON.stringify(s.am)};D.outbox=[];D.auL=[]`);
  }
  // amRet: amanah.return with the customer, and both gone
  const old = JSON.parse(ev(dom, `amRet('am-old1');JSON.stringify({op:D.outbox[D.outbox.length-1],au:D.auL[0],am:D.am,ids:D.items.map(i=>i.id)})`));
  const storage = newStorage(s); AM.returnAmanah(storage, { item_id: 'am-old1', customer: 'أبو حسن' });
  const after = C.load(storage), op = after.outbox[after.outbox.length - 1];
  assert.deepEqual([op.type, op.payload, after.auL[0].type, after.auL[0].det], [old.op.type, old.op.payload, old.au.type, old.au.det]);
  assert.deepEqual([after.am, after.items.map((i) => i.id)], [old.am, old.ids]);
  dom.window.close();
});

test('groups() puts the amanat late, due today or later by the device date; formProblem() refuses what amanah.add refuses', async () => {
  const now = new Date('2030-01-05T10:00:00').getTime();
  const s = { items: [{ id: 'a1', name: 'خاتم', w: 6.1, k: 21 }, { id: 'a2', name: 'سوار', w: 18.2, k: 21 }, { id: 'a3', name: 'قلادة', w: 24, k: 18 }],
    am: [{ item_id: 'a3', customer: 'زينب', due: '2030-01-08' }, { item_id: 'a1', customer: 'حسين', due: '2030-01-03', has_sig: 1 }, { item_id: 'a2', customer: 'أم علي', due: '2030-01-05' }, { item_id: 'gone', customer: 'x', due: '2030-01-09' }] };
  const gr = AM.groups(s, now);
  assert.deepEqual([gr.late.map((a) => a.item_id), gr.today.map((a) => a.item_id), gr.later.map((a) => a.item_id)], [['a1'], ['a2'], ['a3', 'gone']]);
  assert.deepEqual([gr.late[0].days, gr.today[0].days, gr.later[0].days, gr.n, Math.round(gr.w * 10) / 10], [-2, 0, 3, 4, 48.3]);
  assert.deepEqual([gr.late[0].name, gr.late[0].w, gr.late[0].has_sig, gr.later[1].name], ['خاتم', 6.1, true, ''], 'an amanah with no item still shows');
  assert.deepEqual(AM.groups({}, now), { late: [], today: [], later: [], n: 0, w: 0 });
  assert.deepEqual(AM.emptyForm(now), { customer: '', phone: '', name: 'خاتم', w: '', k: 21, reason: 'فحص', due: '2030-01-12', signature: null }, 'due in seven days, as amForm');
  // M3.5.1: the dates as the approved design shows them (the Iraqi month names), with the year only when it is not this year
  assert.deepEqual(['2030-01-08', '2030-12-21', '2031-01-03', '2030-13-01', '5/1/2030'].map((d) => AM.arDate(d, now)), ['8 كانون الثاني', '21 كانون الأول', '3 كانون الثاني 2031', '2030-13-01', '5/1/2030']);
  assert.deepEqual([gr.late[0], gr.today[0], gr.later[0]].map((a) => [AM.dueLine(a, now), AM.lateTag(a)]), [['كان مستحقاً 3 كانون الثاني', 'متأخرة يومين'], ['', 'اليوم'], ['8 كانون الثاني', '']]);
  // the server's own refusals (lib/domain/ops.ts amanah.add), checked against it
  const f = { ...AM.emptyForm(now), customer: 'علي', w: '5' };
  const cases = [
    [{ customer: '  ' }, 'أكمل اسم الزبون والوزن وتاريخ الاستحقاق'], [{ w: '' }, 'أكمل اسم الزبون والوزن وتاريخ الاستحقاق'], [{ w: '0' }, 'أكمل اسم الزبون والوزن وتاريخ الاستحقاق'],
    [{ w: '-1' }, 'أكمل اسم الزبون والوزن وتاريخ الاستحقاق'], [{ due: '' }, 'أكمل اسم الزبون والوزن وتاريخ الاستحقاق'],
    [{ customer: 'س'.repeat(81) }, 'اسم الزبون مطلوب'], [{ w: '100000.1' }, 'الوزن غير صالح'], [{ due: '5/1/2030' }, 'تاريخ الاستحقاق مطلوب'],
    [{ reason: 'تصليح' }, 'سبب الأمانة غير صالح'], [{ signature: 'x'.repeat(20) }, 'التوقيع غير صالح'], [{ signature: 'data:image/png;base64,' + 'A'.repeat(AM.SIG_MAX - 21) }, 'التوقيع غير صالح'],
  ];
  for (const [o, msg] of cases) assert.equal(AM.formProblem({ ...f, ...o }), msg, JSON.stringify(o).slice(0, 80));
  for (const o of [{}, { customer: 'س'.repeat(80) }, { w: '100000' }, { w: '0.1' }, { signature: 'data:image/png;base64,' + 'A'.repeat(AM.SIG_MAX - 22) }]) assert.equal(AM.formProblem({ ...f, ...o }), null, JSON.stringify(o).slice(0, 80));
  assert.deepEqual(AM.REASONS, ['فحص', 'إصلاح', 'ضمان', 'أخرى']);
  // and the server: what passes the screen is applied, what it refuses is refused by the server too
  const storage = memStorage({ [C.KEY]: saved });
  const api = C.createApi(nodeFetch, () => C.load(storage).auth.token, base);
  AM.addAmanah(storage, { ...f, w: '100000', signature: 'data:image/png;base64,' + 'A'.repeat(AM.SIG_MAX - 22) });
  for (const [o] of cases.slice(5)) C.enqueue(storage, 'amanah.add', AM.payload({ ...f, ...o }));
  const r = await C.pushAll(storage, api);
  assert.deepEqual([r.applied, r.rejected.length], [1, cases.length - 5], JSON.stringify(r));
  assert.deepEqual(r.rejected.map((x) => x.message), cases.slice(5).map(([, m]) => m), 'the same messages as the server');
  assert.throws(() => AM.addAmanah(storage, { ...f, reason: 'تصليح' }), /سبب الأمانة غير صالح/);
});

test('pullState keeps the queued amanat, and drops a queued return, as amAdd and amRet show them', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  const api = C.createApi(nodeFetch, () => C.load(storage).auth.token, base);
  await C.pullState(storage, api);
  const pre = new Set(C.load(storage).am.map((a) => a.item_id)), mineAm = () => C.load(storage).am.filter((a) => !pre.has(a.item_id)); // amanat of earlier tests in this store
  const f = { ...AM.emptyForm(), customer: 'على الخادم', w: '3' };
  const onServer = AM.addAmanah(storage, f);
  assert.equal((await C.pushAll(storage, api)).applied, 1);
  await C.pullState(storage, api);
  const queued = AM.addAmanah(storage, { ...f, customer: 'معلّقة', due: '2000-01-01', signature: 'data:image/png;base64,AAAA' });
  AM.returnAmanah(storage, { item_id: onServer.item_id, customer: 'على الخادم' });
  await C.pullState(storage, api);
  const st = C.load(storage), am = mineAm();
  assert.deepEqual(am.map((a) => a.item_id), [queued.item_id], 'the queued one shows, the returned one does not');
  assert.deepEqual([am[0].customer, am[0].has_sig, am[0].due], ['معلّقة', true, '2000-01-01']);
  assert.equal(st.am[0].item_id, queued.item_id, 'first, by its due date');
  assert.ok(st.items.some((i) => i.id === queued.item_id && i.status === 'أمانة' && i.barcode === 'AM' + queued.item_id.slice(-6)));
  assert.ok(!st.items.some((i) => i.id === onServer.item_id), 'the returned item is gone');
  assert.equal((await C.pushAll(storage, api)).applied, 2);
  await C.pullState(storage, api);
  assert.deepEqual(mineAm().map((a) => a.item_id), [queued.item_id], 'and once sent, the server has the same');
  const op = (type, payload) => ({ op_id: C.uid(), type, payload, t: 5, sid: 's' });
  assert.deepEqual(C.withQueued([{ id: 'x', status: 'أمانة' }], [op('amanah.add', { item_id: 'x', name: 'محلي', customer: 'ع' })]), [{ id: 'x', status: 'أمانة' }], 'an amanah item the server has is not added twice');
  assert.deepEqual(C.withQueuedAm(null, []), []);
  assert.deepEqual(C.withQueuedAm([{ item_id: 'x', due: '2030-01-01', customer: 'من الخادم' }], [op('amanah.add', { item_id: 'x', customer: 'محلي', due: '2031-01-01' })]), [{ item_id: 'x', due: '2030-01-01', customer: 'من الخادم' }], 'not twice');
  assert.deepEqual(C.withQueuedAm([{ item_id: 'b', due: '2030-02-01' }, { nope: 1 }], [op('amanah.add', { item_id: 'a', customer: 'ع', phone: '', reason: 'فحص', due: '2030-01-01' })]).map((a) => a.item_id), ['a', 'b'], 'sorted by due, rows without an id left out');
  // equal due dates keep their order (the comparator gives 0), the newest last
  const same = [{ item_id: 'p', due: '2030-01-01' }, { item_id: 'q', due: '2030-01-01' }, { item_id: 'r', due: '2030-03-01' }];
  assert.deepEqual(C.withQueuedAm(same, [op('amanah.add', { item_id: 'n', due: '2030-01-01', cust_id: 'cu-1' })]).map((a) => [a.item_id, a.cust_id ?? '-']), [['p', '-'], ['q', '-'], ['n', 'cu-1'], ['r', '-']]);
  assert.equal(C.withQueuedAm([], [op('amanah.add', { item_id: 'n', due: '2030-01-01', cust_id: 7 })])[0].cust_id, null, 'no saved customer: null');
});

// M3.5.2: the workshop's base (web/src/app/workshop.ts and web/src/client/ops.ts) against wsSave, woCreate, woStatus, rvCalc and rvSubmit
// in the real old interface (public/mods2.js), and against the server's own refusals (workshop.set and workorder.* in lib/domain/ext.ts).
const WK = require('../web/src/app/workshop.ts'), FM = require('../web/src/app/format.ts');
const wkOps = (over = {}) => ({ ...C.emptyOps(), workshops: [{ id: 'ws-1', name: 'ورشة أبو علي', phone: '', active: true }, { id: 'ws-0', name: 'ورشة معطّلة', phone: '', active: false }],
  orders: [{ id: 'wo-1', no: 'W-2026-0001', workshop_id: 'ws-1', t_sent: 1, due: '2030-01-10', w_in: 20, k: 21, descr: '', w_expected: 19, item_ids: [], gp_in: 121500, status: 'open' },
    { id: 'wo-2', no: 'W-2026-0002', workshop_id: 'ws-1', t_sent: 2, due: '2030-01-12', w_in: 20, k: 21, descr: '', w_expected: 19, item_ids: [], gp_in: 121500, status: 'ready' }], ...over });
const wkState = (over = {}) => saleState({ auth: { token: 't', store_id: 'st1', user: { name: 'المالك', role: 'owner' } },
  st: { name: 'x', stamp_fee: 2500, waste_max_pct: 3, currency: 'د.ع' }, orgs: [{ name: 'تركي', active: 1 }, { name: 'عراقي', active: 1 }, { name: 'إماراتي', active: 0 }], ops: wkOps(), ...over });
const oldWk = (dom, s) => { oldSet(dom, s); ev(dom, `D.ops=${JSON.stringify(s.ops)};D._t_ops=Date.now();D.orgs=${JSON.stringify(s.orgs)};go('wk')`); };

test('saveWorkshop(), createOrder() and setOrderStatus() queue what wsSave(), woCreate() and woStatus() do', async () => {
  const dom = await oldApp(saved), s = wkState(), swap = (x, from, to) => JSON.parse(JSON.stringify(x).split(from).join(to));
  oldWk(dom, s);
  // wsSave: the name trimmed, the phone with the country code, pushed at the end
  let old = JSON.parse(ev(dom, `WK_.ws=1;render();$('#ws_n').value='  ورشة النجف ';$('#ws_p').value='0770 111 2233';wsSave();JSON.stringify({op:D.outbox.at(-1),au:D.auL[0],ws:D.ops.workshops})`));
  let storage = newStorage(s), p = WK.saveWorkshop(storage, s, '  ورشة النجف ', '0770 111 2233'), after = C.load(storage), op = after.outbox.at(-1);
  assert.deepEqual([op.type, swap(op.payload, p.id, old.op.payload.id), after.auL[0].type, after.auL[0].det], [old.op.type, old.op.payload, old.au.type, old.au.det], 'as wsSave');
  assert.deepEqual(swap(WK.opsOf(after).workshops.map(({ pending, ...w }) => w), p.id, old.op.payload.id), old.ws, 'shown at once, as wsSave pushes it');
  assert.equal(WK.opsOf(after).workshops.at(-1).pending, true);
  // woCreate: from pieces (their weight and carat), and from a weight typed in
  const forms = [
    { workshop_id: 'ws-1', due: '2030-02-01', w_expected: '24', descr: '  سلسلتان ', item_ids: ['it-s1', 'it-s2'], w_in: '', k: 21 },
    { workshop_id: 'ws-1', due: '2030-02-03', w_expected: '10', descr: '', item_ids: [], w_in: '10.5', k: 18 },
    { workshop_id: 'ws-1', due: '2030-02-04', w_expected: '2.9', descr: 'كسر', item_ids: ['it-s6'], w_in: '', k: 21 }, // the scrap goes too, by its own carat
  ];
  for (const f of forms) {
    ev(dom, `D.items=${JSON.stringify(s.items)};D.outbox=[];D.auL=[]`);
    old = JSON.parse(ev(dom, `(()=>{const v=${JSON.stringify(f)};WK_.no=1;WK_.sel=Object.fromEntries(v.item_ids.map(x=>[x,true]));render();$('#wo_ws').value=v.workshop_id;$('#wo_due').value=v.due;$('#wo_ex').value=v.w_expected;$('#wo_d').value=v.descr;
      if($('#wo_win')){$('#wo_win').value=v.w_in;$('#wo_k').value=String(v.k)}woCreate();return JSON.stringify({op:D.outbox.at(-1),au:D.auL[0],st:D.items.map(i=>[i.id,i.status])})})()`));
    assert.equal(old.op.type, 'workorder.create', 'the old app queued it: ' + JSON.stringify(f));
    storage = newStorage(s); assert.equal(WK.orderProblem(s, f), null, JSON.stringify(f));
    const q = WK.createOrder(storage, s, f); after = C.load(storage); op = after.outbox.at(-1);
    assert.deepEqual([op.type, swap(op.payload, q.id, old.op.payload.id), after.auL[0].type, after.auL[0].det], [old.op.type, old.op.payload, old.au.type, old.au.det], 'as woCreate: ' + JSON.stringify(f));
    assert.deepEqual(after.items.map((i) => [i.id, i.status]), old.st, 'the pieces sent are at the workshop, as woCreate shows them');
    const o = WK.opsOf(after).orders[0];
    assert.deepEqual([o.id, o.no, o.pending, o.status, o.w_in, o.k, o.w_expected, o.due], [q.id, '', 'create', 'open', f.item_ids.length ? WK.inOf(s, f).w_in : 10.5, f.item_ids.length ? s.items.find((i) => i.id === f.item_ids[0]).k : 18, Number(f.w_expected), f.due], 'and the order waits for its number');
  }
  assert.equal(WK.inOf(s, forms[0]).w_in, 24.6);
  // the old app's own refusals, in its order
  const base = forms[1];
  for (const [o, msg] of [[{ workshop_id: '' }, 'أضف ورشة أولاً'], [{ w_expected: '' }, 'أدخل الوزن المتوقع'], [{ w_expected: '0' }, 'أدخل الوزن المتوقع'], [{ due: '' }, 'حدد تاريخ التسليم'],
    [{ item_ids: ['it-s1', 'it-s3'] }, 'القطع المرسلة بعيارات مختلفة — أرسلها بأمرين'], [{ w_in: '' }, 'أدخل الوزن الداخل أو اختر قطعاً'], [{ w_in: '-2' }, 'أدخل الوزن الداخل أو اختر قطعاً']]) {
    const f = { ...base, ...o };
    assert.equal(WK.orderProblem(s, f), msg, JSON.stringify(o));
    const toast = ev(dom, `(()=>{const v=${JSON.stringify(f)};D.outbox=[];WK_.no=1;WK_.sel=Object.fromEntries(v.item_ids.map(x=>[x,true]));render();$('#wo_ws').innerHTML+='<option value="">-</option>';$('#wo_ws').value=v.workshop_id;$('#wo_due').value=v.due;$('#wo_ex').value=v.w_expected;
      if($('#wo_win')){$('#wo_win').value=v.w_in;$('#wo_k').value=String(v.k)}woCreate();return D.outbox.length+'|'+$('#toast').textContent.trim()})()`);
    assert.equal(toast, '0|' + msg, 'the old app refuses it the same: ' + JSON.stringify(o));
  }
  assert.throws(() => WK.createOrder(newStorage(s), s, { ...base, w_in: '' }), /أدخل الوزن الداخل أو اختر قطعاً/);
  // woStatus: the status, with the status as its description
  for (const x of ['in_production', 'ready']) {
    ev(dom, `D.ops=${JSON.stringify(s.ops)};D.outbox=[];D.auL=[]`);
    old = JSON.parse(ev(dom, `woStatus('wo-1','${x}');JSON.stringify({op:D.outbox.at(-1),au:D.auL[0],o:D.ops.orders[0].status})`));
    storage = newStorage(s); WK.setOrderStatus(storage, s.ops.orders[0], x); after = C.load(storage); op = after.outbox.at(-1);
    assert.deepEqual([op.type, op.payload, after.auL[0].type, after.auL[0].det], [old.op.type, old.op.payload, old.au.type, old.au.det]);
    assert.equal(WK.opsOf(after).orders.find((o) => o.id === 'wo-1').status, old.o);
  }
  assert.throws(() => WK.setOrderStatus(newStorage(s), { id: 'wo-1', status: 'received' }, 'ready'), /مُستلَم/);
  assert.throws(() => WK.setOrderStatus(newStorage(s), { id: 'wo-1', status: 'open' }, 'received'), /حالة غير صالحة/);
  dom.window.close();
});

test('calc() and receiveOrder() compute and queue what rvCalc() and rvSubmit() do; the fee is a whole number, not rounded', async () => {
  const dom = await oldApp(saved), s = wkState(), o = s.ops.orders[1], money = (n) => FM.f(n) + ' د.ع';
  oldWk(dom, s);
  const cases = [
    { rows: [{ name: ' سلسلة ', w: '9.4', origin: 'تركي', stamped: true }, { name: 'خاتم', w: '9.8', origin: 'عراقي', stamped: false }], fee: '15000' }, // 4% lost: above 3
    { rows: [{ name: 'طقم', w: '19.95', origin: 'تركي', stamped: true }], fee: '' },
    { rows: [{ name: 'طقم', w: '12', origin: 'تركي', stamped: true }, { name: '', w: '', origin: 'تركي', stamped: true }], fee: '0' }, // an empty row is left out
  ];
  for (const c of cases) {
    const old = JSON.parse(ev(dom, `(()=>{const c=${JSON.stringify(c)};D.outbox=[];D.auL=[];woRecv('wo-2');for(let i=1;i<c.rows.length;i++)RV_.rows.push({id:uid(),name:'',w:'',origin:'تركي',stamped:true});recvDraw();
      c.rows.forEach((r,i)=>{$('#rv_n'+i).value=r.name;$('#rv_w'+i).value=r.w;$('#rv_o'+i).value=r.origin;$('#rv_s'+i).value=r.stamped?'1':'0'});$('#rv_fee').value=c.fee;rvCalc();
      const sum=[...$('#rv_sum').children].filter(d=>d.children.length===2).map(d=>d.lastElementChild.textContent),ids=RV_.rows.map(r=>r.id);rvSubmit();return JSON.stringify({sum,ids,op:D.outbox.at(-1),au:D.auL[0]})})()`));
    const rows = c.rows.map((r, i) => ({ ...r, id: old.ids[i] })), k = WK.calc(s, o, rows, c.fee);
    const mine = [I.g(k.out) + ' غ', I.g(k.loss) + ' غ (' + I.g(k.pct) + '%)' + (k.over ? ' ⚠ فوق الحد' : ''), FM.f(k.gold), money(k.total)];
    assert.deepEqual(mine, old.sum, 'as rvCalc: ' + JSON.stringify(c));
    assert.equal(WK.receiveProblem(s, o, rows, c.fee), null);
    const storage = newStorage(s), p = WK.receiveOrder(storage, s, o, rows, c.fee), after = C.load(storage), op = after.outbox.at(-1);
    assert.deepEqual([op.type, op.payload, after.auL[0].type, after.auL[0].det], [old.op.type, old.op.payload, old.au.type, old.au.det], 'as rvSubmit');
    assert.deepEqual(p, op.payload);
    assert.equal(WK.opsOf(after).orders.find((x) => x.id === o.id).pending, 'receive', 'waits for the sync');
  }
  const k = WK.calc(s, o, cases[0].rows, '15000');
  assert.deepEqual([Math.round(k.out * 1000) / 1000, Math.round(k.loss * 1000) / 1000, Math.round(k.pct * 1000) / 1000, k.gold, k.n, k.total, k.max, k.over, k.exceeds], [19.2, 0.8, 4, 2430000, 2, 2450000, 3, true, false]);
  assert.equal(WK.calc({ ...s, st: {} }, o, cases[0].rows, '').max, 3, 'the default limit, as rvCalc');
  assert.equal(WK.calc({ ...s, st: { waste_max_pct: 5 } }, o, cases[0].rows, '').over, false);
  const at5 = WK.calc({ ...s, st: { waste_max_pct: 5 } }, o, [{ name: 'x', w: '19', origin: 'تركي', stamped: true }], '');
  assert.deepEqual([at5.pct, at5.over], [5, false], 'at the limit is not above it');
  const more = WK.calc(s, o, [{ name: 'x', w: '21', origin: 'تركي', stamped: true }], '');
  assert.deepEqual([more.loss, more.pct, more.exceeds], [0, 0, true], 'more out than in: no loss, and flagged');
  assert.equal(WK.calc(s, o, [{ name: 'x', w: '20.03', origin: 'تركي', stamped: true }], '').exceeds, true);
  assert.equal(WK.calc(s, o, [{ name: 'x', w: '20.01', origin: 'تركي', stamped: true }], '').exceeds, false, 'within 0.1%');
  // the old app rounds a fee with a fraction; the new one refuses it (decision 7)
  const old = JSON.parse(ev(dom, `(()=>{D.outbox=[];woRecv('wo-2');$('#rv_n0').value='سلسلة';$('#rv_w0').value='19';$('#rv_fee').value='1500.7';rvSubmit();return JSON.stringify(D.outbox.at(-1).payload)})()`));
  assert.equal(old.fee, 1501, 'the old app rounds it');
  const one = [{ id: 'r1', name: 'سلسلة', w: '19', origin: 'تركي', stamped: true }];
  for (const fee of ['1500.7', '-1', 'abc', '1e20']) assert.equal(WK.receiveProblem(s, o, one, fee), 'أجرة الورشة غير صالحة', fee);
  assert.deepEqual([WK.feeOf(''), WK.feeOf(' 0 '), WK.feeOf('25000')], [0, 0, 25000]);
  for (const [rows, msg] of [[[{ ...one[0], w: '' }], 'أدخل قطعة واحدة على الأقل'], [[{ ...one[0], name: '  ' }], 'اسم كل قطعة مطلوب'], [[{ ...one[0], w: '20.03' }], 'الوزن الخارج أكبر من الداخل'],
    [[{ ...one[0], origin: 'إماراتي' }], 'منشأ غير معرَّف أو معطَّل'], [[{ ...one[0], origin: 'كسر' }], 'منشأ غير معرَّف أو معطَّل']]) {
    assert.equal(WK.receiveProblem(s, o, rows, ''), msg, msg);
    const r = JSON.parse(ev(dom, `(()=>{const r=${JSON.stringify(rows[0])};D.outbox=[];woRecv('wo-2');$('#rv_n0').value=r.name;$('#rv_w0').value=r.w;rvSubmit();return JSON.stringify([D.outbox.length,$('#toast').textContent.trim()])})()`));
    if (!/منشأ/.test(msg)) assert.deepEqual(r, [0, msg], 'the old app refuses it the same: ' + msg);
  }
  assert.equal(WK.receiveProblem(s, { ...o, status: 'received' }, one, ''), 'أمر الشغل غير موجود أو مُستلَم سابقاً');
  const withScrap = { ...s, orgs: [...s.orgs, { name: 'كسر', active: 1 }] };
  assert.equal(WK.receiveProblem(withScrap, o, [{ ...one[0], origin: 'كسر' }], ''), 'منشأ غير معرَّف أو معطَّل', 'scrap is never an origin for new pieces, as the server');
  assert.deepEqual(WK.newRow(s).origin, 'تركي', 'the first origin in use, as woRecv');
  assert.equal(WK.newRow({ ...s, orgs: [] }).origin, 'تركي', 'or the first of the wages');
  dom.window.close();
});

test('what the workshop screen refuses before the queue, the server refuses with the same message; what passes, it applies', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  const api = C.createApi(nodeFetch, () => C.load(storage).auth.token, base);
  await C.pullState(storage, api);
  const org = C.load(storage).orgs.find((o) => o.active).name;
  C.enqueue(storage, 'price.set', { prices: { 18: 98000, 21: 121500, 24: 141000 } });
  const ws = WK.saveWorkshop(storage, C.load(storage), 'ورشة الكرادة', '07701234567'), off = WK.saveWorkshop(storage, C.load(storage), 'ورشة مغلقة', '');
  C.enqueue(storage, 'workshop.set', { ...off, active: false });
  const it = (id, k, status = 'جديد') => C.enqueue(storage, 'item.add', { item: { id, name: 'قطعة ' + id, w: 5, k, origin: org, stamped: true, status, note: status === 'محجوزة' ? 'زبون' : '' } });
  const ids = { a: C.uid(), b: C.uid(), c: C.uid(), h: C.uid() };
  it(ids.a, 21); it(ids.b, 21); it(ids.c, 18); it(ids.h, 21, 'محجوزة');
  let r = await C.pushAll(storage, api); assert.equal(r.rejected.length, 0, JSON.stringify(r));
  await C.pullState(storage, api); await C.pullOps(storage, api);
  let s = C.load(storage);
  assert.deepEqual(WK.opsOf(s).workshops.filter((w) => [ws.id, off.id].includes(w.id)).map((w) => [w.name, w.phone, w.active]), [['ورشة الكرادة', '9647701234567', true], ['ورشة مغلقة', '', false]]);
  // workshop.set
  for (const [n, p, msg] of [['', '', 'اسم الورشة مطلوب'], ['ع'.repeat(81), '', 'اسم الورشة مطلوب'], ['ورشة', '123', 'رقم الهاتف غير صالح']]) {
    assert.equal(WK.workshopProblem(s, n, p), msg); assert.throws(() => WK.saveWorkshop(storage, s, n, p), new RegExp(msg));
    C.enqueue(storage, 'workshop.set', { id: C.uid(), name: n.trim(), phone: p });
  }
  assert.equal(WK.workshopProblem(s, 'ع'.repeat(80), '07701234567'), null);
  r = await C.pushAll(storage, api);
  assert.deepEqual(r.rejected.map((x) => x.message), ['اسم الورشة مطلوب', 'اسم الورشة مطلوب', 'رقم الهاتف غير صالح'], 'the server refuses them the same');
  // workorder.create: what the server checks (the old app's own first checks are not sent, and the mixed carats differ in wording)
  const f = { ...WK.emptyOrder(s), workshop_id: ws.id, w_expected: '9', item_ids: [ids.a, ids.b] };
  const noPrice = [9, 14, 22].find((k) => !(Number(s.prices[k]) > 0)); assert.ok(noPrice, 'a carat with no price in this store'); // earlier tests price some
  const cases = [
    [{ workshop_id: off.id }, 'الورشة غير موجودة أو معطَّلة'], [{ due: '1/2/2030' }, 'تاريخ التسليم المتوقع مطلوب'], [{ item_ids: [ids.a, ids.a] }, 'قائمة القطع غير صالحة'],
    [{ item_ids: [ids.a, 'missing-1'] }, 'قطعة غير موجودة'], [{ item_ids: [ids.h] }, 'تُرسل القطع الجديدة والكسر فقط'], [{ w_expected: '10.02' }, 'الوزن المتوقع أكبر من الداخل'],
    [{ item_ids: [], w_in: '2000000', w_expected: '9' }, 'الوزن الداخل غير صالح'], [{ item_ids: [], w_in: '5', k: noPrice, w_expected: '4' }, 'سعر الغرام لهذا العيار غير مُدخل.'],
    [{ item_ids: [], w_in: '5', k: 23, w_expected: '4' }, 'عيار غير صالح'],
  ];
  for (const [o, msg] of cases) { assert.equal(WK.orderProblem(s, { ...f, ...o }), msg, JSON.stringify(o)); C.enqueue(storage, 'workorder.create', WK.orderPayload({ ...f, ...o })); }
  assert.equal(WK.orderProblem(s, { ...f, item_ids: [ids.a, ids.c] }), 'القطع المرسلة بعيارات مختلفة — أرسلها بأمرين', 'the old app\'s words; the server says it shorter');
  r = await C.pushAll(storage, api);
  assert.deepEqual(r.rejected.map((x) => x.message), cases.map(([, m]) => m), 'the same messages as the server');
  // what passes is applied: the pieces go to the workshop, and the order waits for its number until it is read
  assert.equal(WK.orderProblem(s, { ...f, w_expected: '10.005' }), null, 'within 0.1%');
  const made = WK.createOrder(storage, s, f), byWeight = WK.createOrder(storage, s, { ...f, item_ids: [], w_in: '3.3703', k: 18, w_expected: '3' });
  s = C.load(storage);
  assert.deepEqual([s.items.find((i) => i.id === ids.a).status, WK.opsOf(s).orders.slice(0, 2).map((o) => [o.id, o.pending, o.no])], ['عند الورشة', [[byWeight.id, 'create', ''], [made.id, 'create', '']]]);
  r = await C.pushAll(storage, api); assert.deepEqual([r.applied, r.rejected.length], [2, 0], JSON.stringify(r));
  await C.pullState(storage, api); await C.pullOps(storage, api); s = C.load(storage);
  const o = WK.opsOf(s).orders.find((x) => x.id === made.id);
  assert.ok(/^W/.test(o.no) && !o.pending && o.w_in === 10 && o.k === 21 && o.gp_in === 121500, JSON.stringify(o));
  assert.equal(s.items.find((i) => i.id === ids.a).status, 'عند الورشة');
  // workorder.status and workorder.receive
  WK.setOrderStatus(storage, o, 'ready');
  const one = (x = {}) => [{ id: C.uid(), name: 'سلسلة', w: '9.6', origin: org, stamped: true, ...x }];
  const bad = [[one({ w: '10.02' }), '', 'الوزن الخارج أكبر من الداخل'], [one({ origin: 'لا منشأ' }), '', 'منشأ غير معرَّف أو معطَّل'], [one(), '1.5', 'أجرة الورشة غير صالحة'], [one(), '-3', 'أجرة الورشة غير صالحة']];
  for (const [rows, fee, msg] of bad) { assert.equal(WK.receiveProblem(s, o, rows, fee), msg); C.enqueue(storage, 'workorder.receive', { ...WK.receivePayload(o, rows, '0'), fee: Number(fee) }); }
  const big = { ...o, w_in: 300000 };
  assert.equal(WK.receiveProblem(s, big, one({ w: '100001' }), ''), 'وزن القطعة غير صالح');
  r = await C.pushAll(storage, api);
  assert.deepEqual([r.applied, r.rejected.map((x) => x.message)], [1, bad.map(([, , m]) => m)], 'the status applies; the receipts are refused as the screen refuses them');
  const rows = one({ w: '9.6' }); rows.push({ ...one()[0], name: 'خاتم', w: '0', origin: org });
  const p = WK.receiveOrder(storage, s, o, rows, '15000');
  assert.deepEqual([p.items.length, p.fee, p.items[0].k], [1, 15000, 21], 'the empty row is left out');
  r = await C.pushAll(storage, api); assert.deepEqual([r.applied, r.rejected.length], [1, 0], JSON.stringify(r));
  await C.pullState(storage, api); await C.pullOps(storage, api); s = C.load(storage);
  const done = WK.opsOf(s).orders.find((x) => x.id === made.id), k = WK.calc(s, o, rows, '15000');
  assert.deepEqual([done.status, done.w_out, done.loss_g, done.loss_pct, done.fee, done.total_cost], ['received', 9.6, 0.4, 4, 15000, k.total], 'what calc() showed is what the server records');
  assert.ok(s.items.some((i) => i.id === p.items[0].id && i.status === 'جديد'), 'the piece is in the inventory');
  // a weight with a fraction (review of #250): the gold's value is the server's Math.round(w_in × gp_in), so calc() and the server agree
  const bw = WK.opsOf(s).orders.find((x) => x.id === byWeight.id), rows2 = [{ id: C.uid(), name: 'خاتم', w: '3.2', origin: org, stamped: false }];
  assert.deepEqual([bw.w_in, bw.k, bw.gp_in], [3.3703, 18, 98000]);
  const k2 = WK.calc(s, bw, rows2, '7000');
  assert.equal(k2.gold, 330289, '3.3703 × 98,000 = 330,289.4, rounded as the server rounds it');
  assert.equal(WK.calc(s, { w_in: 3.3707, gp_in: 98000 }, [], '').gold, 330329, '330,328.6 up, as Math.round');
  WK.receiveOrder(storage, s, bw, rows2, '7000');
  r = await C.pushAll(storage, api); assert.deepEqual([r.applied, r.rejected.length], [1, 0], JSON.stringify(r));
  await C.pullOps(storage, api); s = C.load(storage);
  const bwDone = WK.opsOf(s).orders.find((x) => x.id === byWeight.id);
  assert.deepEqual([bwDone.total_cost, bwDone.w_out, bwDone.loss_g], [k2.total, 3.2, 0.17], 'the same total as the server, to the dinar');
  assert.ok(!s.items.some((i) => i.id === ids.a), 'the pieces sent were used up (مُسلَّمة), out of the inventory');
  assert.equal(WK.late(done, Date.parse('2099-01-01')), false, 'a received order is never late');
});

test('pullOps() reads every page into ops as the old app keeps it; opsOf() shows the queued workshop operations on top', async () => {
  const s0 = wkState({ ops: null }), page = (n, extra = {}) => ({ ...C.emptyOps(), workshops: [{ id: 'w' + n, name: 'و' + n, phone: '', active: true }], suppliers: [{ id: 's' + n, name: 'م' + n }],
    orders: [{ id: 'o1', no: 'W-1', status: 'open' }], eval: { suppliers: [], workshops: [{ id: 'w1' }] }, eval_error: null, server_time: 9, ...extra });
  const calls = [], fakeApi = (pages) => async (m, p) => { calls.push(m + ' ' + p); const x = pages.shift(); if (x instanceof Error) throw x; return x; };
  let storage = newStorage(s0);
  assert.equal(await C.pullOps(storage, fakeApi([{ body: page(1), next: 'c 1' }, { body: page(2, { workshops: [{ id: 'w2' }, { id: 'w3' }], suppliers: [{ id: 's2' }] }), next: null }])), null);
  assert.deepEqual(calls, ['GET /ops/overview', 'GET /ops/overview?after=c%201']);
  let st = C.load(storage);
  assert.deepEqual([st.ops.workshops.map((w) => w.id), st.ops.suppliers.map((x) => x.id), st.ops.orders.map((o) => o.id), st.ops.eval.workshops, st.ops.server_time], [['w1', 'w2', 'w3'], ['s1', 's2'], ['o1'], [{ id: 'w1' }], 9], 'the paged lists joined, the rest from the first page');
  assert.deepEqual([st._n_ops, st._e_ops, typeof st._t_ops], [null, '', 'number']);
  // refused (403): its message, and the last read stays; offline: it throws, nothing changes
  const kept = st.ops;
  assert.equal(await C.pullOps(storage, fakeApi([new C.ApiError('غير مسموح', 403, 'FORBIDDEN')])), 'غير مسموح');
  st = C.load(storage); assert.deepEqual([st.ops, st._e_ops], [kept, 'غير مسموح']);
  await assert.rejects(C.pullOps(storage, fakeApi([new C.ApiError('net', 0, '', true)])));
  assert.deepEqual(C.load(storage).ops, kept);
  // a seller does not read it; and a read that ends in another store writes nothing
  calls.length = 0;
  assert.equal(await C.pullOps(newStorage(wkState({ ops: null, auth: { token: 't', store_id: 'st1', user: { name: 'ب', role: 'seller' } } })), fakeApi([])), null);
  assert.deepEqual(calls, [], 'no request for a seller');
  assert.equal(C.canReadOps(wkState({ auth: { token: 't', store_id: 'st1', user: { name: 'م', role: 'accountant' } } })), true);
  storage = newStorage(s0);
  const swapStore = async () => { C.update(storage, (x) => { x.auth = { ...x.auth, store_id: 'st2' }; }); return { body: page(1), next: null }; };
  await C.pullOps(storage, swapStore); assert.equal(C.load(storage).ops, null, 'another store: nothing written');
  // opsOf: the queued operations, in order, on what was read
  const op = (type, payload, t = 5, sid = 'st1') => ({ op_id: C.uid(), type, payload, t, sid });
  const s = wkState({ outbox: [
    op('workshop.set', { id: 'ws-new', name: 'ورشة جديدة', phone: '964770' }), op('workshop.set', { id: 'ws-1', name: 'أبو علي الجديدة', phone: '9647', active: false }),
    op('workorder.create', { id: 'wo-n', workshop_id: 'ws-1', due: '2030-03-01', w_expected: 20, descr: 'د', item_ids: ['it-s1', 'it-s2'] }, 77),
    op('workorder.create', { id: 'wo-w', workshop_id: 'ws-1', due: '2030-03-02', w_expected: 4, descr: '', w_in: 4.5, k: 18 }),
    op('workorder.create', { id: 'wo-1', workshop_id: 'ws-1', due: '2030-03-02', w_expected: 4, w_in: 4.5, k: 18 }), // already read: not twice
    op('workorder.status', { id: 'wo-1', status: 'in_production' }), op('workorder.receive', { id: 'wo-2', items: [], fee: 0 }),
    op('workorder.status', { id: 'wo-x', status: 'ready' }), op('workshop.set', { id: 'ws-other', name: 'متجر آخر' }, 5, 'st9'),
  ] });
  s.ops.orders.push({ id: 'wo-r', no: 'W-3', status: 'received', due: '2000-01-01' });
  s.outbox.push(op('workorder.status', { id: 'wo-r', status: 'ready' }), op('workorder.receive', { id: 'wo-r' }));
  const v = WK.opsOf(s);
  assert.deepEqual(v.workshops.map((w) => [w.id, w.name, w.active, !!w.pending]), [['ws-1', 'أبو علي الجديدة', false, false], ['ws-0', 'ورشة معطّلة', false, false], ['ws-new', 'ورشة جديدة', true, true]], 'another store\'s operation is not shown');
  assert.deepEqual(v.orders.map((o) => [o.id, o.status, o.pending || '']), [['wo-w', 'open', 'create'], ['wo-n', 'open', 'create'], ['wo-1', 'in_production', ''], ['wo-2', 'ready', 'receive'], ['wo-r', 'received', '']]);
  const n = v.orders.find((o) => o.id === 'wo-n'), w = v.orders.find((o) => o.id === 'wo-w');
  assert.deepEqual([n.w_in, n.k, n.t_sent, n.item_ids, n.w_expected, n.descr, n.due, n.no], [24.6, 21, 77, ['it-s1', 'it-s2'], 20, 'د', '2030-03-01', '']);
  assert.deepEqual([w.w_in, w.k], [4.5, 18]);
  assert.deepEqual(s.ops.orders.map((o) => [o.id, o.status, o.pending || '']), [['wo-1', 'open', ''], ['wo-2', 'ready', ''], ['wo-r', 'received', '']], 'what was read is not changed');
  assert.deepEqual(WK.opsOf(wkState({ ops: null })), { ...C.emptyOps(), workshops: [], orders: [] });
  assert.deepEqual([WK.wsName(v, 'ws-new'), WK.wsName(v, 'nope')], ['ورشة جديدة', '—']);
  // late as lateD: past the whole due day, unless received
  const at = Date.parse('2030-01-10T23:59:59'), t0 = new Date('2030-01-10T12:00:00').getTime();
  assert.deepEqual([WK.late({ due: '2030-01-10', status: 'open' }, at), WK.late({ due: '2030-01-10', status: 'open' }, at + 1), WK.late({ due: '2030-01-09', status: 'ready' }, t0), WK.late({ due: '', status: 'open' }, t0)], [false, true, true, false]);
  // the order's form as woForm: the first active workshop, due in seven days, carat 21; the pieces as its list
  assert.deepEqual(WK.emptyOrder(wkState(), t0), { workshop_id: 'ws-1', due: '2030-01-17', w_expected: '', descr: '', item_ids: [], w_in: '', k: 21 });
  assert.equal(WK.emptyOrder(wkState({ ops: wkOps({ workshops: [{ id: 'z', active: false }] }) }), t0).workshop_id, '');
  assert.deepEqual(WK.candidates(wkState()).map((i) => i.id), ['it-s1', 'it-s2', 'it-s3', 'it-s4', 'it-s6', 'it-s7'], 'new and scrap pieces, as woForm lists them');
  assert.deepEqual(WK.candidates(wkState({ brSel: 'b2' })), [], 'of the selected branch');
  // withQueued: a queued order moves its pieces to the workshop, as woCreate
  assert.deepEqual(C.withQueued([{ id: 'a', status: 'جديد' }, { id: 'b', status: 'كسر' }, { id: 'c', status: 'جديد' }], [op('workorder.create', { id: 'o', item_ids: ['a', 'b'] })]).map((i) => i.status), ['عند الورشة', 'عند الورشة', 'جديد']);
  assert.deepEqual(C.withQueued([{ id: 'a', status: 'جديد' }], [op('workorder.create', { id: 'o', w_in: 3, k: 21 })]).map((i) => i.status), ['جديد'], 'by weight: no piece moves');
});

// M3.6.0: the suppliers' base (web/src/app/suppliers.ts) against spSave, poCalc, poSubmit, rcVar, rcCalc, rcSubmit, spStmt and spPay in the
// real old interface (public/mods2.js), and against the server's own refusals (supplier.set, po.*, supplier.pay in lib/domain/ext.ts).
const SP = require('../web/src/app/suppliers.ts');
const spOps = (over = {}) => ({ ...C.emptyOps(),
  suppliers: [{ id: 'sp-1', name: 'مورد دبي', phone: '', notes: '', active: true }, { id: 'sp-0', name: 'مورد مغلق', phone: '', notes: '', active: false }],
  pos: [{ id: 'po-1', no: 'P-2026-0001', supplier_id: 'sp-1', currency: 'USD', fx_rate: 1310, lines: [{ w: 100, k: 21, origin: 'تركي', price: 70 }, { w: 50, k: 18, origin: 'عراقي', price: 60 }], shipping: 50000, fees: 0, due: '2030-01-10', created_t: 1, status: 'partial' }],
  receipts: [{ id: 'rc-1', po_id: 'po-1', t: 2, w_total: 40, value_iqd: 3668000, extra_iqd: 13333, detail: { lines: { 0: 40 } } }],
  payments: [{ id: 'pay-1', supplier_id: 'sp-1', t: 3, amount: 1000000, note: 'دفعة أولى' }],
  eval: { suppliers: [{ id: 'sp-1', name: 'مورد دبي', payable: 3668000, paid: 1000000, balance: 2668000, shortage_pct: 0, unstamped_pct: 0, avg_days: null, late_pct: 0, premium_pct: null, eff_cost_g: null, alerts: [] }], workshops: [] }, ...over });
const spState = (over = {}) => wkState({ ops: spOps(), ...over });
const oldSp = (dom, s) => { oldSet(dom, s); ev(dom, `D.ops=${JSON.stringify(s.ops)};D._t_ops=Date.now();D.orgs=${JSON.stringify(s.orgs)};go('sp')`); };
const spMoney = (n) => FM.f(n) + ' د.ع';

test('saveSupplier(), poCalc() and createPo() queue and show what spSave(), poCalc() and poSubmit() do; shipping and fees are whole numbers', async () => {
  const dom = await oldApp(saved), s = spState(), swap = (x, from, to) => JSON.parse(JSON.stringify(x).split(from).join(to));
  oldSp(dom, s);
  // spSave: the name and notes trimmed, the phone with the country code, pushed at the end
  let old = JSON.parse(ev(dom, `SP_.sup=1;render();$('#sp_n').value='  مورد البصرة ';$('#sp_p').value='0770 111 2233';$('#sp_o').value=' ذهب خام ';spSave();JSON.stringify({op:D.outbox.at(-1),au:D.auL[0],sp:D.ops.suppliers})`));
  let storage = newStorage(s), p = SP.saveSupplier(storage, s, '  مورد البصرة ', '0770 111 2233', ' ذهب خام '), after = C.load(storage), op = after.outbox.at(-1);
  assert.deepEqual([op.type, swap(op.payload, p.id, old.op.payload.id), after.auL[0].type, after.auL[0].det], [old.op.type, old.op.payload, old.au.type, old.au.det], 'as spSave');
  assert.deepEqual(swap(SP.suppliersOf(after).suppliers.map(({ pending, ...x }) => x), p.id, old.op.payload.id), old.sp, 'shown at once, as spSave pushes it');
  assert.equal(SP.suppliersOf(after).suppliers.at(-1).pending, true);
  assert.equal(ev(dom, `D.outbox=[];SP_.sup=1;render();$('#sp_n').value='  ';spSave();D.outbox.length+'|'+$('#toast').textContent.trim()`), '0|اسم المورد مطلوب');
  assert.equal(SP.supplierProblem(s, '  ', ''), 'اسم المورد مطلوب');
  // poSubmit and poCalc: in dinars, and in dollars with a rate, shipping and fees
  const forms = [
    { supplier_id: 'sp-1', currency: 'IQD', fx: '1310', shipping: '0', fees: '0', due: '2030-02-01', lines: [{ origin: 'تركي', k: 21, w: '50', price: '118000' }, { origin: 'عراقي', k: 18, w: '20.5', price: '95000' }] },
    { supplier_id: 'sp-1', currency: 'USD', fx: '1310.5', shipping: '25000', fees: '10000', due: '2030-02-03', lines: [{ origin: 'تركي', k: 24, w: '12.34', price: '88.75' }] },
  ];
  for (const fm of forms) {
    ev(dom, `D.outbox=[];D.auL=[]`);
    old = JSON.parse(ev(dom, `(()=>{const v=${JSON.stringify(fm)};SP_.po=1;SP_.lines=v.lines.map(l=>({origin:l.origin,k:l.k,w:l.w,price:l.price}));render();$('#po_s').value=v.supplier_id;$('#po_c').value=v.currency;$('#po_fx').value=v.fx;$('#po_sh').value=v.shipping;$('#po_fe').value=v.fees;$('#po_due').value=v.due;
      poCalc();const sum=[...$('#po_sum').children].map(d=>d.lastElementChild.textContent);poSubmit();return JSON.stringify({sum,op:D.outbox.at(-1),au:D.auL[0]})})()`));
    assert.equal(old.op.type, 'po.create', 'the old app queued it: ' + JSON.stringify(fm));
    const k = SP.poCalc(fm);
    assert.deepEqual([I.g(k.w) + ' غ', spMoney(k.value), spMoney(k.extra), k.perG === null ? '—' : spMoney(k.perG)], old.sum, 'as poCalc: ' + fm.currency);
    storage = newStorage(s); assert.equal(SP.poProblem(s, fm), null, JSON.stringify(fm));
    const q = SP.createPo(storage, s, fm); after = C.load(storage); op = after.outbox.at(-1);
    assert.deepEqual([op.type, swap(op.payload, q.id, old.op.payload.id), after.auL[0].type, after.auL[0].det], [old.op.type, old.op.payload, old.au.type, old.au.det], 'as poSubmit: ' + fm.currency);
    const po = SP.suppliersOf(after).pos[0];
    assert.deepEqual([po.id, po.no, po.pending, po.status, po.fx_rate, po.shipping, po.fees], [q.id, '', 'create', 'open', fm.currency === 'IQD' ? 1 : 1310.5, Number(fm.shipping), Number(fm.fees)], 'it waits for its number');
  }
  assert.deepEqual(SP.poCalc({ ...forms[0], lines: [{ origin: 'تركي', k: 21, w: '', price: '' }] }), { w: 0, value: 0, extra: 0, perG: null }, 'no weight: no cost per gram');
  assert.equal(SP.poPayload(forms[0]).fx_rate, undefined, 'no rate for dinars, as poSubmit');
  // the old app's own refusals, in its order
  const base = forms[1];
  for (const [o, msg] of [[{ supplier_id: '' }, 'أضف مورداً أولاً'], [{ lines: [{ origin: 'تركي', k: 21, w: '', price: '5' }] }, 'أكمل وزن وسعر كل بند'], [{ lines: [{ origin: 'تركي', k: 21, w: '5', price: '0' }] }, 'أكمل وزن وسعر كل بند'],
    [{ fx: '0' }, 'سعر الصرف مطلوب'], [{ fx: '' }, 'سعر الصرف مطلوب'], [{ due: '' }, 'تاريخ التسليم مطلوب']]) {
    const fm = { ...base, ...o };
    assert.equal(SP.poProblem(s, fm), msg, JSON.stringify(o));
    const toast = ev(dom, `(()=>{const v=${JSON.stringify(fm)};D.outbox=[];SP_.po=1;SP_.lines=v.lines.map(l=>({origin:l.origin,k:l.k,w:l.w,price:l.price}));render();$('#po_s').innerHTML+='<option value="">-</option>';$('#po_s').value=v.supplier_id;$('#po_c').value=v.currency;$('#po_fx').value=v.fx;$('#po_sh').value=v.shipping;$('#po_fe').value=v.fees;$('#po_due').value=v.due;
      poSubmit();return D.outbox.length+'|'+$('#toast').textContent.trim()})()`);
    assert.equal(toast, '0|' + msg, 'the old app refuses it the same: ' + JSON.stringify(o));
  }
  assert.equal(SP.poProblem(s, { ...base, currency: 'IQD', fx: '' }), null, 'no rate is needed for dinars');
  assert.equal(SP.poProblem(s, { ...base, supplier_id: 'sp-0', due: '' }), 'تاريخ التسليم مطلوب', 'the old app\'s checks come first, before the server\'s');
  assert.throws(() => SP.createPo(newStorage(s), s, { ...base, due: '' }), /تاريخ التسليم مطلوب/);
  // the old app rounds shipping and fees with a fraction; the new one refuses them (decision 3)
  old = JSON.parse(ev(dom, `(()=>{const v=${JSON.stringify(base)};D.outbox=[];SP_.po=1;SP_.lines=v.lines.map(l=>({...l}));render();$('#po_s').value=v.supplier_id;$('#po_c').value='USD';$('#po_fx').value='1310';$('#po_sh').value='1500.7';$('#po_fe').value='99.5';$('#po_due').value=v.due;poSubmit();return JSON.stringify(D.outbox.at(-1).payload)})()`));
  assert.deepEqual([old.shipping, old.fees], [1501, 100], 'the old app rounds them');
  for (const [sh, fe] of [['1500.7', '0'], ['0', '99.5'], ['-1', '0'], ['0', 'abc'], ['1e20', '0']]) assert.equal(SP.poProblem(s, { ...base, shipping: sh, fees: fe }), 'الشحن/الرسوم غير صالحة', sh + ' ' + fe);
  assert.deepEqual([SP.intOf(''), SP.intOf(' 0 '), SP.intOf('25000'), SP.intOf('2.5')], [0, 0, 25000, NaN]);
  // the form as poForm: the first active supplier, dinars, a rate of 1310, nothing for shipping and fees, due in 14 days, one line of carat 21
  const t0 = new Date('2030-01-10T12:00:00').getTime();
  assert.deepEqual(SP.emptyPo(s, t0), { supplier_id: 'sp-1', currency: 'IQD', fx: '1310', shipping: '0', fees: '0', due: '2030-01-24', lines: [{ origin: 'تركي', k: 21, w: '', price: '' }] });
  assert.equal(SP.emptyPo(spState({ ops: spOps({ suppliers: [{ id: 'z', active: false }] }) }), t0).supplier_id, '');
  dom.window.close();
});

test('variance() and receivePo() compute and queue what rcVar(), rcCalc() and rcSubmit() do; paySupplier() as spPay(), the amount not rounded', async () => {
  const dom = await oldApp(saved), s = spState(), po = SP.suppliersOf(s).pos[0];
  oldSp(dom, s);
  const cases = [
    { rows: [[{ name: ' سلسلة ', w: '30', stamped: true }, { name: 'خاتم', w: '20.5', stamped: false }], [{ name: 'سوار', w: '25', stamped: true }]], close: false }, // partial
    { rows: [[{ name: 'طقم', w: '59.8', stamped: true }], [{ name: 'حلق', w: '49.9', stamped: true }, { name: '', w: '', stamped: true }]], close: true }, // closing within 0.5%
    { rows: [[{ name: 'طقم', w: '55', stamped: true }], [{ name: 'حلق', w: '50', stamped: true }]], close: true, note: ' نقص من المورد ' }, // closing 5% short: confirmed, with a note
  ];
  for (const c of cases) {
    const old = JSON.parse(ev(dom, `(()=>{const c=${JSON.stringify(c)};D.outbox=[];D.auL=[];poRecv('po-1');c.rows.forEach((rs,i)=>{for(let j=1;j<rs.length;j++)RC_.lines[i].push({id:uid(),name:'',w:'',stamped:true})});rcDraw();
      c.rows.forEach((rs,i)=>rs.forEach((r,j)=>{$('#rc_n'+i+'_'+j).value=r.name;$('#rc_w'+i+'_'+j).value=r.w;$('#rc_s'+i+'_'+j).value=r.stamped?'1':'0'}));$('#rc_close').checked=c.close;rcRead();rcCalc();
      if(c.note){$('#rc_conf').checked=true;$('#rc_note').value=c.note}const sum=[...$('#rc_sum').querySelectorAll('.it')].map(d=>[d.children[0].textContent,d.children[1].textContent]),ids=RC_.lines.map(rs=>rs.map(r=>r.id));
      rcSubmit();return JSON.stringify({sum,ids,op:D.outbox.at(-1),au:D.auL[0]})})()`));
    const fm = { lines: c.rows.map((rs, i) => rs.map((r, j) => ({ ...r, id: old.ids[i][j] }))), close: c.close, confirm: !!c.note, note: c.note || '' }, v = SP.suppliersOf(s);
    const mine = SP.variance(s, v, po, fm).map((x) => ['بند ' + (x.i + 1) + ': مطلوب ' + I.g(x.ordered) + ' · مستلم ' + I.g(x.got), (x.diff > 0 ? '+' : '') + I.g(x.diff) + 'غ (' + I.g(x.pct) + '%)']);
    assert.deepEqual(mine, old.sum, 'as rcCalc: ' + JSON.stringify(c.rows));
    assert.equal(SP.needsConfirm(s, v, po, fm), !!c.note);
    assert.equal(SP.receiveProblem(s, v, po, fm), null);
    const storage = newStorage(s), p = SP.receivePo(storage, s, po, fm), after = C.load(storage), op = after.outbox.at(-1);
    assert.deepEqual([op.type, op.payload, after.auL[0].type, after.auL[0].det], [old.op.type, old.op.payload, old.au.type, old.au.det], 'as rcSubmit');
    assert.deepEqual(p, op.payload);
    assert.equal(SP.suppliersOf(after).pos[0].pending, 'receive', 'waits for the sync');
  }
  const v = SP.suppliersOf(s), one = (o = {}) => ({ lines: [[{ id: 'r1', name: 'سلسلة', w: '30', stamped: true, ...o }], []], close: false, confirm: false, note: '' });
  for (const [fm, msg] of [[one({ name: ' ' }), 'اسم كل قطعة مطلوب'], [one({ name: '', w: '' }), 'أدخل قطعة واحدة على الأقل'], [{ ...one({ w: '55' }), close: true }, 'أكّد فرق الوزن وأضف ملاحظة'],
    [{ ...one({ w: '55' }), close: true, confirm: true, note: '  ' }, 'أكّد فرق الوزن وأضف ملاحظة']]) {
    assert.equal(SP.receiveProblem(s, v, po, fm), msg, msg);
    const r = JSON.parse(ev(dom, `(()=>{const r=${JSON.stringify(fm.lines[0][0])};D.outbox=[];poRecv('po-1');$('#rc_n0_0').value=r.name;$('#rc_w0_0').value=r.w;$('#rc_close').checked=${fm.close};rcRead();rcCalc();
      if(${fm.confirm}){$('#rc_conf').checked=true;$('#rc_note').value=${JSON.stringify(fm.note)}}rcSubmit();return JSON.stringify([D.outbox.length,$('#toast').textContent.trim()])})()`));
    assert.deepEqual(r, [0, msg], 'the old app refuses it the same: ' + msg);
  }
  assert.equal(SP.receiveProblem(s, v, { ...po, status: 'received' }, one()), 'أمر الشراء غير موجود أو مُغلَق');
  assert.equal(SP.receiveProblem(s, v, po, one({ w: '100001' })), 'وزن القطعة غير صالح');
  assert.equal(SP.receiveProblem(s, v, { ...po, fx_rate: 1e12 }, one({ w: '50000' })), 'قيمة الاستلام تتجاوز الحد المسموح', 'the server\'s technical ceiling');
  // the tolerance at the server's rounding (r3, then r2): 99.4996 g of 100 is 0.5% for the server, so no confirmation; the old app asks for one
  const edge = { lines: [[{ id: 'r1', name: 'طقم', w: '59.4996', stamped: true }], [{ id: 'r2', name: 'حلق', w: '50', stamped: true }]], close: true, confirm: false, note: '' };
  assert.deepEqual(SP.variance(s, v, po, edge)[0], { i: 0, ordered: 100, got: 99.5, diff: -0.5, pct: 0.5, over: false });
  assert.equal(SP.receiveProblem(s, v, po, edge), null);
  assert.equal(ev(dom, `(()=>{poRecv('po-1');$('#rc_n0_0').value='طقم';$('#rc_w0_0').value='59.4996';$('#rc_n1_0').value='حلق';$('#rc_w1_0').value='50';$('#rc_close').checked=true;rcRead();return String(rcVar()[0].over)})()`), 'true', 'the old app counts 0.5004%');
  assert.equal(SP.variance({ ...s, st: { po_tol_pct: 0 } }, v, po, edge)[0].over, true, 'a tolerance of 0 is kept, not the default');
  const r2 = { ...edge, lines: [[{ id: 'r1', name: 'طقم', w: '59.496', stamped: true }], edge.lines[1]] };
  assert.deepEqual(SP.variance(s, v, po, r2)[0], { i: 0, ordered: 100, got: 99.496, diff: -0.504, pct: 0.5, over: false }, '0.504% is 0.5% to the server (r2)');
  const neg = { ...edge, lines: [[{ id: 'r1', name: 'طقم', w: '59.8', stamped: true }, { id: 'r3', name: 'x', w: '-5', stamped: true }, { id: 'r4', name: 'y', w: '0', stamped: true }], edge.lines[1]] };
  assert.equal(SP.variance(s, v, po, neg)[0].got, 99.8, 'a row with no weight or a negative one is not sent, so it is not counted');
  assert.deepEqual(SP.receivePayload(s, v, po, neg).items.map((x) => x.id), ['r1', 'r2'], 'and it is left out of the payload');
  // review of #256: a row with a name or a weight but no valid weight is refused at its place, never dropped; a wholly empty row is left out
  const rowsOf = (extra) => ({ lines: [[{ id: 'r1', name: 'طقم', w: '30', stamped: true }, { id: 'r5', stamped: true, ...extra }], [{ id: 'r2', name: '', w: '', stamped: true }]], close: false, confirm: false, note: '' });
  for (const x of [{ name: 'سوار', w: '' }, { name: 'سوار', w: '0' }, { name: 'سوار', w: '-2' }, { name: '', w: 'abc' }, { name: ' ', w: '0' }, { name: '', w: ' -1 ' }])
    assert.equal(SP.receiveProblem(s, v, po, rowsOf(x)), 'وزن القطعة 2 في البند 1 غير صالح', JSON.stringify(x));
  assert.equal(SP.receiveProblem(s, v, po, { ...rowsOf({ name: '', w: '' }), lines: [[{ id: 'r1', name: 'طقم', w: '30', stamped: true }], [{ id: 'r2', name: 'حلق', w: '0', stamped: true }]] }), 'وزن القطعة 1 في البند 2 غير صالح', 'the line is named too');
  assert.equal(SP.receiveProblem(s, v, po, rowsOf({ name: '  ', w: '  ' })), null, 'a wholly empty row is left out');
  assert.equal(ev(dom, `(()=>{D.outbox=[];poRecv('po-1');RC_.lines[0].push({id:uid(),name:'',w:'',stamped:true});rcDraw();$('#rc_n0_0').value='طقم';$('#rc_w0_0').value='30';$('#rc_n0_1').value='سوار';$('#rc_w0_1').value='';rcSubmit();return String(D.outbox.at(-1).payload.items.length)})()`), '1', 'the old app drops the named row with no weight');
  assert.deepEqual([SP.tolOf({ ...s, st: {} }), SP.tolOf({ ...s, st: { po_tol_pct: 2 } })], [0.5, 2]);
  assert.deepEqual(SP.emptyRc(po).lines.map((rs) => rs.map((r) => [r.name, r.w, r.stamped])), [[['', '', true]], [['', '', true]]], 'a row for each line, as poRecv');
  // spPay: the amount, its note trimmed, the amount in the currency as its description
  const old = JSON.parse(ev(dom, `(()=>{D.outbox=[];D.auL=[];spStmt('sp-1');$('#sp_amt').value='250000';$('#sp_nt').value=' نقداً ';spPay('sp-1');return JSON.stringify({op:D.outbox.at(-1),au:D.auL[0]})})()`));
  let storage = newStorage(s);
  const pay = SP.paySupplier(storage, s, 'sp-1', '250000', ' نقداً '), after = C.load(storage), op = after.outbox.at(-1);
  assert.deepEqual([op.type, { ...op.payload, id: old.op.payload.id }, after.auL[0].type, after.auL[0].det], [old.op.type, old.op.payload, old.au.type, old.au.det], 'as spPay');
  assert.deepEqual(SP.suppliersOf(after).payments[0], { id: pay.id, supplier_id: 'sp-1', t: op.t, amount: 250000, note: 'نقداً', pending: true }, 'shown at once, waiting for the sync');
  assert.equal(SP.statement(SP.suppliersOf(after), 'sp-1').ev.balance, 2668000, 'the balance stays the server\'s until it is read');
  // the old app rounds an amount with a fraction; the new one refuses it (decision 3)
  assert.equal(JSON.parse(ev(dom, `(()=>{D.outbox=[];spStmt('sp-1');$('#sp_amt').value='1500.7';spPay('sp-1');return JSON.stringify(D.outbox.at(-1).payload)})()`)).amount, 1501, 'the old app rounds it');
  assert.equal(ev(dom, `(()=>{D.outbox=[];spStmt('sp-1');$('#sp_amt').value='';spPay('sp-1');return D.outbox.length+'|'+$('#toast').textContent.trim()})()`), '0|أدخل المبلغ');
  for (const [a, msg] of [['', 'أدخل المبلغ'], ['0', 'أدخل المبلغ'], ['-5', 'أدخل المبلغ'], ['1500.7', 'المبلغ غير صالح'], ['1e20', 'المبلغ غير صالح']]) assert.equal(SP.payProblem(v, 'sp-1', a), msg, a);
  assert.equal(SP.payProblem(v, 'nope', '5'), 'المورد غير موجود');
  assert.equal(SP.payProblem(v, 'sp-0', '5'), null, 'an inactive supplier can still be paid, as the server');
  storage = newStorage(s); assert.throws(() => SP.paySupplier(storage, s, 'sp-1', '2.5', ''), /المبلغ غير صالح/); assert.equal(C.load(storage).outbox.length, 0);
  dom.window.close();
});

test('what the suppliers screen refuses before the queue, the server refuses with the same message; what passes, it applies at the value shown', async () => {
  const storage = memStorage({ [C.KEY]: saved });
  const api = C.createApi(nodeFetch, () => C.load(storage).auth.token, base);
  await C.pullState(storage, api);
  const org = C.load(storage).orgs.find((o) => o.active).name;
  const sp = SP.saveSupplier(storage, C.load(storage), 'مورد الكاظمية', '07701234567', 'سبائك'), off = SP.saveSupplier(storage, C.load(storage), 'مورد مغلق', '', '');
  C.enqueue(storage, 'supplier.set', { ...off, active: false });
  let r = await C.pushAll(storage, api); assert.equal(r.rejected.length, 0, JSON.stringify(r));
  await C.pullOps(storage, api);
  let s = C.load(storage);
  assert.deepEqual(SP.suppliersOf(s).suppliers.filter((x) => [sp.id, off.id].includes(x.id)).map((x) => [x.name, x.phone, x.notes, x.active]), [['مورد الكاظمية', '9647701234567', 'سبائك', true], ['مورد مغلق', '', '', false]]);
  // supplier.set
  for (const [n, p, msg] of [['', '', 'اسم المورد مطلوب'], ['ع'.repeat(81), '', 'اسم المورد مطلوب'], ['مورد', '123', 'رقم الهاتف غير صالح']]) {
    assert.equal(SP.supplierProblem(s, n, p), msg); assert.throws(() => SP.saveSupplier(storage, s, n, p, ''), new RegExp(msg));
    C.enqueue(storage, 'supplier.set', { id: C.uid(), name: n.trim(), phone: p, notes: '' });
  }
  assert.equal(SP.supplierProblem(s, 'ع'.repeat(80), '07701234567'), null);
  r = await C.pushAll(storage, api);
  assert.deepEqual(r.rejected.map((x) => x.message), ['اسم المورد مطلوب', 'اسم المورد مطلوب', 'رقم الهاتف غير صالح'], 'the server refuses them the same');
  // po.create: what the server checks (the old app's own first checks are not sent)
  const line = { origin: org, k: 21, w: '10', price: '90.25' }, fm = { ...SP.emptyPo(s), supplier_id: sp.id, currency: 'USD', fx: '1310.5', shipping: '30000', fees: '0', lines: [line, { ...line, k: 18, w: '6.5', price: '70' }] };
  const cases = [
    [{ supplier_id: off.id }, 'المورد غير موجود أو معطَّل'], [{ currency: 'GBP' }, 'عملة غير مدعومة'], [{ fx: '2000000' }, 'سعر الصرف غير صالح'],
    [{ lines: Array.from({ length: 31 }, () => line) }, 'أدخل بنود الأمر (1–30)'], [{ lines: [{ ...line, w: '2000000' }] }, 'وزن البند غير صالح'], [{ lines: [{ ...line, k: 23 }] }, 'عيار غير صالح'],
    [{ lines: [{ ...line, price: '2000000000' }] }, 'سعر الغرام غير صالح'], [{ lines: [{ ...line, origin: 'لا منشأ' }] }, 'منشأ غير معرَّف أو معطَّل'], [{ lines: [{ ...line, origin: 'كسر' }] }, 'منشأ غير معرَّف أو معطَّل'],
    [{ due: '1/2/2030' }, 'تاريخ التسليم مطلوب'],
  ];
  for (const [o, msg] of cases) { assert.equal(SP.poProblem(s, { ...fm, ...o }), msg, JSON.stringify(o).slice(0, 80)); C.enqueue(storage, 'po.create', SP.poPayload({ ...fm, ...o })); }
  for (const [sh, fe] of [[1.5, 0], [0, -1]]) { assert.equal(SP.poProblem(s, { ...fm, shipping: String(sh), fees: String(fe) }), 'الشحن/الرسوم غير صالحة'); C.enqueue(storage, 'po.create', { ...SP.poPayload(fm), shipping: sh, fees: fe }); }
  r = await C.pushAll(storage, api);
  assert.deepEqual(r.rejected.map((x) => x.message), [...cases.map(([, m]) => m), 'الشحن/الرسوم غير صالحة', 'الشحن/الرسوم غير صالحة'], 'the same messages as the server');
  // what passes is applied, and waits for its number until it is read
  const made = SP.createPo(storage, s, fm), edge = SP.createPo(storage, s, { ...fm, currency: 'IQD', shipping: '0', lines: [{ ...line, w: '10', price: '118000' }] });
  s = C.load(storage); assert.deepEqual(SP.suppliersOf(s).pos.slice(0, 2).map((x) => [x.id, x.pending, x.no]), [[edge.id, 'create', ''], [made.id, 'create', '']]);
  r = await C.pushAll(storage, api); assert.deepEqual([r.applied, r.rejected.length], [2, 0], JSON.stringify(r));
  await C.pullOps(storage, api); s = C.load(storage);
  let v = SP.suppliersOf(s), po = v.pos.find((x) => x.id === made.id);
  assert.ok(/^P/.test(po.no) && !po.pending && po.status === 'open' && po.fx_rate === 1310.5 && po.shipping === 30000, JSON.stringify(po));
  // po.receive: refused as the screen refuses it, and the server's own variance refusal when the confirmation is left out
  const rows = (w0, w1) => ({ lines: [[{ id: C.uid(), name: 'سبيكة', w: w0, stamped: true }], [{ id: C.uid(), name: w1 ? 'خاتم' : '', w: w1, stamped: false }]], close: false, confirm: false, note: '' });
  let fr = rows('100001', ''); assert.equal(SP.receiveProblem(s, v, po, fr), 'وزن القطعة غير صالح'); C.enqueue(storage, 'po.receive', SP.receivePayload(s, v, po, fr));
  fr = { ...rows('9', '6.5'), close: true }; assert.equal(SP.receiveProblem(s, v, po, fr), 'أكّد فرق الوزن وأضف ملاحظة'); C.enqueue(storage, 'po.receive', SP.receivePayload(s, v, po, fr));
  r = await C.pushAll(storage, api);
  assert.deepEqual(r.rejected.map((x) => x.message.split(' ').slice(0, 3).join(' ')), ['وزن القطعة غير', 'فرق وزن يتجاوز'], JSON.stringify(r.rejected));
  // a partial receipt: the value the server records is Math.round(w × price × rate) for each piece, as the screen explains it
  fr = rows('4.4', '2.35'); const p1 = SP.receivePo(storage, s, po, fr);
  r = await C.pushAll(storage, api); assert.deepEqual([r.applied, r.rejected.length], [1, 0], JSON.stringify(r));
  await C.pullState(storage, api); await C.pullOps(storage, api); s = C.load(storage); v = SP.suppliersOf(s); po = v.pos.find((x) => x.id === made.id);
  const rc = v.receipts.find((x) => x.po_id === po.id), want = Math.round(4.4 * 90.25 * 1310.5) + Math.round(2.35 * 70 * 1310.5);
  assert.deepEqual([po.status, rc.w_total, rc.value_iqd, SP.got(v, po), SP.receivedOf(v, po)], ['partial', 6.75, want, 6.75, { 0: 4.4, 1: 2.35 }]);
  assert.ok(p1.items.every((x) => s.items.some((i) => i.id === x.id && i.status === 'جديد')), 'the pieces are in the inventory after the sync');
  // closing at the server's rounding: 9.94996 g of 10 counts 0.5%, so it closes with no confirmation
  fr = rows('5.54996', '4.15'); assert.deepEqual(SP.variance(s, v, po, { ...fr, close: true }).map((x) => [x.got, x.pct, x.over]), [[9.95, 0.5, false], [6.5, 0, false]]);
  SP.receivePo(storage, s, po, { ...fr, close: true });
  r = await C.pushAll(storage, api); assert.deepEqual([r.applied, r.rejected.length], [1, 0], 'closed with no confirmation, as the screen said: ' + JSON.stringify(r));
  await C.pullOps(storage, api); s = C.load(storage); v = SP.suppliersOf(s);
  assert.equal(v.pos.find((x) => x.id === made.id).status, 'received');
  // closing above the tolerance with the confirmation and the note: applied, with the variance
  const po2 = v.pos.find((x) => x.id === edge.id), fr2 = { lines: [[{ id: C.uid(), name: 'سبيكة', w: '9', stamped: true }]], close: true, confirm: true, note: ' نقص ' };
  assert.equal(SP.receiveProblem(s, v, po2, fr2), null); assert.deepEqual(SP.receivePayload(s, v, po2, fr2).note, 'نقص');
  SP.receivePo(storage, s, po2, fr2); r = await C.pushAll(storage, api); assert.deepEqual([r.applied, r.rejected.length], [1, 0], JSON.stringify(r));
  // supplier.pay: refused as the screen refuses it, then applied; the statement takes its totals from the server
  for (const [a, id, msg] of [[1.5, sp.id, 'المبلغ غير صالح'], [5, 'missing-supplier', 'المورد غير موجود']]) { C.enqueue(storage, 'supplier.pay', { id: C.uid(), supplier_id: id, amount: a, note: '' }); assert.equal(SP.payProblem(v, id, String(a)), msg); }
  r = await C.pushAll(storage, api); assert.deepEqual(r.rejected.map((x) => x.message), ['المبلغ غير صالح', 'المورد غير موجود']);
  SP.paySupplier(storage, s, sp.id, '250000', 'نقداً'); r = await C.pushAll(storage, api); assert.deepEqual([r.applied, r.rejected.length], [1, 0]);
  await C.pullOps(storage, api); s = C.load(storage); v = SP.suppliersOf(s);
  const stm = SP.statement(v, sp.id);
  assert.deepEqual([stm.ev.paid, stm.payments.map((x) => [x.amount, x.note, !!x.pending]), stm.receipts.length, stm.capped], [250000, [[250000, 'نقداً', false]], 3, false]);
  assert.equal(stm.ev.payable, stm.receipts.reduce((a, x) => a + x.value_iqd, 0), 'the server\'s payable is the value received (with nothing past the read limit)');
  assert.equal(stm.ev.balance, stm.ev.payable - stm.ev.paid);
});

test('suppliersOf() shows the queued supplier operations on top of what was read; statement() says when a list read is at its limit', () => {
  const op = (type, payload, t = 5, sid = 'st1') => ({ op_id: C.uid(), type, payload, t, sid });
  const s = spState({ outbox: [
    op('supplier.set', { id: 'sp-new', name: 'مورد جديد', phone: '964770', notes: 'ن' }), op('supplier.set', { id: 'sp-1', name: 'دبي الجديد', phone: '9647', notes: 'x', active: false }),
    op('po.create', { id: 'po-n', supplier_id: 'sp-1', currency: 'USD', fx_rate: 1310.5, lines: [{ w: 10, k: 21, origin: 'تركي', price: 90 }], shipping: 30000, fees: 0, due: '2030-03-01' }, 77),
    op('po.create', { id: 'po-d', supplier_id: 'sp-1', currency: 'IQD', lines: [], shipping: 0, fees: 0, due: '2030-03-02' }),
    op('po.create', { id: 'po-1', supplier_id: 'sp-1', currency: 'IQD', lines: [] }), // already read: not twice
    op('po.receive', { po_id: 'po-1', items: [], close: false }), op('supplier.pay', { id: 'pay-n', supplier_id: 'sp-1', amount: 5000, note: 'ن' }, 88),
    op('supplier.pay', { id: 'pay-1', supplier_id: 'sp-1', amount: 9 }), op('supplier.set', { id: 'sp-other', name: 'متجر آخر' }, 5, 'st9'),
  ] });
  s.ops.pos.push({ id: 'po-r', no: 'P-3', supplier_id: 'sp-0', lines: [], status: 'received', due: '2000-01-01' });
  s.ops.receipts.push({ id: 'rc-r', po_id: 'po-r', t: 4, w_total: 7, value_iqd: 1, detail: { lines: { 0: 7 } } });
  s.ops.payments.push({ id: 'pay-0', supplier_id: 'sp-0', t: 1, amount: 3, note: '' });
  s.outbox.push(op('po.receive', { po_id: 'po-r' }));
  const v = SP.suppliersOf(s);
  assert.deepEqual(v.suppliers.map((x) => [x.id, x.name, x.active, !!x.pending]), [['sp-1', 'دبي الجديد', false, false], ['sp-0', 'مورد مغلق', false, false], ['sp-new', 'مورد جديد', true, true]], 'another store\'s operation is not shown');
  assert.deepEqual(v.pos.map((x) => [x.id, x.status, x.pending || '']), [['po-d', 'open', 'create'], ['po-n', 'open', 'create'], ['po-1', 'partial', 'receive'], ['po-r', 'received', '']]);
  const n = v.pos.find((x) => x.id === 'po-n');
  assert.deepEqual([n.no, n.fx_rate, n.created_t, n.shipping, n.due, v.pos.find((x) => x.id === 'po-d').fx_rate], ['', 1310.5, 77, 30000, '2030-03-01', 1], 'a dinar order has a rate of 1, as the server stores it');
  assert.deepEqual(v.payments.map((x) => [x.id, x.amount, !!x.pending]), [['pay-n', 5000, true], ['pay-1', 1000000, false], ['pay-0', 3, false]], 'the queued payment first, and one already read not twice');
  assert.deepEqual(s.ops.suppliers.map((x) => x.name), ['مورد دبي', 'مورد مغلق'], 'what was read is not changed');
  assert.deepEqual([SP.spName(v, 'sp-new'), SP.spName(v, 'nope')], ['مورد جديد', '—']);
  assert.deepEqual([SP.ordered(v.pos.find((x) => x.id === 'po-1')), SP.got(v, { id: 'po-1' }), SP.receivedOf(v, { id: 'po-1' })], [150, 40, { 0: 40 }]);
  assert.deepEqual(SP.suppliersOf(spState({ ops: null })), { ...C.emptyOps(), workshops: [], orders: [], suppliers: [], pos: [], receipts: [], payments: [] });
  // the statement: the server's totals, the supplier's receipts and payments; capped when a list read reached the server's limit
  let st = SP.statement(v, 'sp-1');
  assert.deepEqual([st.ev.balance, st.receipts.map((x) => [x.id, x.no]), st.payments.map((x) => x.id), st.capped], [2668000, [['rc-1', 'P-2026-0001']], ['pay-n', 'pay-1'], false], 'its own receipts and payments, not another supplier\'s');
  assert.deepEqual([SP.receivedOf(v, { id: 'po-r' }), SP.got(v, { id: 'po-r' })], [{ 0: 7 }, 7], 'each order its own receipts');
  assert.equal(SP.statement(v, 'sp-0').ev, null, 'no evaluation row: no totals, never totals worked out from the rows');
  const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  for (const [key, n, f] of [['pos', 300, (i) => ({ id: 'p' + i, supplier_id: 'x', lines: [], status: 'open' })], ['receipts', 500, (i) => ({ id: 'r' + i, po_id: 'p', detail: {} })], ['payments', 300, (i) => ({ id: 'y' + i, supplier_id: 'x', amount: 1 })]]) {
    assert.equal(SP.statement(SP.suppliersOf(spState({ ops: spOps({ [key]: many(n, f) }) })), 'sp-1').capped, true, key + ' at its limit');
    assert.equal(SP.statement(SP.suppliersOf(spState({ ops: spOps({ [key]: many(n - 1, f) }) })), 'sp-1').capped, false, key + ' under its limit');
  }
  const queued = spState({ ops: spOps({ payments: many(299, (i) => ({ id: 'y' + i, supplier_id: 'x', amount: 1 })) }), outbox: [op('supplier.pay', { id: 'pay-q', supplier_id: 'sp-1', amount: 5 })] });
  assert.equal(SP.statement(SP.suppliersOf(queued), 'sp-1').capped, false, 'a queued payment is not a row the server cut');
  const queuedPo = spState({ ops: spOps({ pos: many(299, (i) => ({ id: 'p' + i, supplier_id: 'x', lines: [], status: 'open' })) }), outbox: [op('po.create', { id: 'po-q', supplier_id: 'sp-1', currency: 'IQD', lines: [] })] });
  assert.equal(SP.statement(SP.suppliersOf(queuedPo), 'sp-1').capped, false, 'nor a queued order');
  assert.deepEqual(SP.LIMITS, { pos: 300, receipts: 500, payments: 300 });
  assert.deepEqual([SP.money(s, 1234567.4), SP.PO_ST.partial, SP.CURRENCIES], ['1,234,567 د.ع', 'مستلم جزئياً', ['IQD', 'USD', 'AED', 'SAR', 'EUR']]);
});

// M3.7.0: the reports' base (web/src/app/reports.ts) against V.rp, csv, V.au and lgCsv in the real old interface (public/core.js and mods4.js).
const RP = require('../web/src/app/reports.ts');
const rpDay = (n, h = 12) => { const d = new Date(); d.setHours(h, 0, 0, 0); return d.getTime() + n * 864e5; };
const rpLine = (name, w, k, origin, total, wage) => ({ item: { name, w, k, origin }, gp: 121500, metal: total - wage - 2500, wage, stamp: 2500, total });
const rpState = () => {
  const inv = (no, type, t, pay, ls, customer = null) => ({ op_id: 'op-' + (no || t), no, type, t, by: 'المالك', lines: ls, total: ls.reduce((a, l) => a + l.total, 0), pay, customer });
  return wkState({
    st: { name: 'x', stamp_fee: 2500, aml_usd: 4000, usd_rate: 1310, scrap_pct: 92, aml_enforce: 0 },
    invS: [
      inv('S-1', 'sale', rpDay(0, 10), 'cash', [rpLine('قلادة "ذهب"', 18.4, 21, 'تركي', 2400000, 138000), rpLine('حلق', 6.2, 21, 'عراقي', 812345, 26855)]),
      inv('S-2', 'sale', rpDay(0, 11), 'card', [rpLine('محبس', 9.15, 18, 'إماراتي', 990500, 54900)], { name: 'سارة', id_no: 'A1' }),
      inv('S-3', 'sale', rpDay(0, 9), 'cash', [rpLine('طقم كبير', 400, 24, 'تركي', 60000000, 1200000)], { name: 'زيد', id_no: '' }),
      inv('KS-1', 'scrap', rpDay(0, 8), 'cash', [rpLine('كسر', 3, 18, 'كسر', 270480, 0)]),
      inv('S-0', 'sale', rpDay(-2), 'cash', [rpLine('سوار', 12, 21, 'تركي', 1560000, 90000)]),
    ],
    invL: [{ ...inv(null, 'sale', rpDay(0, 13), 'cash', [rpLine('خاتم', 4.6, 21, 'تركي', 600000, 34500)]), op_id: 'op-local' }],
    items: [{ id: 'u1', name: 'أ', w: 1, k: 21, origin: 'تركي', status: 'جديد', stamped: false }, { id: 'u2', name: 'ب', w: 1, k: 21, origin: 'تركي', status: 'جديد', stamped: true }],
    au: [
      { seq: 9, t: rpDay(0, 12), type: 'محاولة منع', user: 'علي', det: 'بيع · RIBA_DEFERRED: آجل', reviewed: false },
      { seq: 8, t: rpDay(0, 11), type: 'قبض غير مؤكد', user: 'علي', det: 'بيع خاتم', reviewed: false },
      { seq: 7, t: rpDay(0, 10), type: 'محاولة منع', user: 'المالك', det: 'بيع · CARD_REF: رقم', reviewed: true },
      { seq: 6, t: rpDay(-3), type: 'محاولة منع', user: 'علي', det: 'بيع · ITEM_UNAVAILABLE: محجوزة', reviewed: false },
      { seq: 5, t: rpDay(-3), type: 'بيع', user: 'المالك', det: 'S-0', reviewed: false },
    ],
    auL: [{ t: rpDay(0, 14), type: 'بيع', user: 'المالك', det: 'خاتم' }],
  });
};
const oldRp = (dom, s) => { oldSet(dom, s); ev(dom, `D.invS=${JSON.stringify(s.invS)};D.invL=${JSON.stringify(s.invL)};D.au=${JSON.stringify(s.au)};D.auL=${JSON.stringify(s.auL)};AF_='';AU_={t:'',u:'',a:'',b:''};RP_.d=ymd(Date.now());RP_.rows=null`); };
const rpText = (dom, html) => { const el = dom.window.document.createElement('div'); el.innerHTML = html; return el; };

test('reports.ts sums what V.rp shows for a day, and its groups row for row', async () => {
  const dom = await oldApp(saved), s = rpState(); oldRp(dom, s);
  const p = RP.periodOf('today'), inv = RP.localInvoices(s, p), x = RP.sales(inv), el = rpText(dom, ev(dom, 'V.rp()')), t = el.textContent, fm = FM.f;
  assert.deepEqual(inv.map((i) => i.op_id), ['op-local', 'op-S-1', 'op-S-2', 'op-S-3', 'op-KS-1'], 'today on the device, the queued sale first, as dayInv; not two days ago');
  assert.ok(t.includes('الإجمالي' + fm(x.total) + `${x.n} فاتورة · ${I.g(x.w)} غ`), 'the total: ' + t);
  assert.ok(t.includes('نقدي: ' + fm(x.cash)) && t.includes('بطاقة: ' + fm(x.card)), 'cash and card');
  assert.ok(t.includes('عمليات شراء الكسر (منفصلة)' + x.scrap.n + fm(x.scrap.paid) + ' د.ع'), 'scrap');
  assert.deepEqual([x.n, x.total, x.cash, x.card, x.scrap, x.wage], [4, 64802845, 63812345, 990500, { n: 1, paid: 270480, w: 3 }, 138000 + 26855 + 54900 + 1200000 + 34500], 'the scrap is apart, and the wage is the lines\' wage');
  const card = [...el.querySelectorAll('.card')].find((c) => c.querySelector('h3')?.textContent === 'حسب العيار'), its = [...card.querySelectorAll('.it')].map((r) => [...r.children].map((c) => c.textContent));
  const want = [...x.byK.map((a) => ['عيار ' + a.key, `${I.g(a.w)} غ — ${fm(a.total)} د.ع`]), ...x.byO.map((a) => [a.key, `${I.g(a.w)} غ — ${fm(a.total)} د.ع`])];
  assert.deepEqual(its.slice().sort(), want.slice().sort(), 'by carat then by origin, the same rows');
  assert.deepEqual(x.byK.map((a) => [a.key, a.n]), [['24', 1], ['21', 3], ['18', 1]], 'largest value first, with the count of lines');
  assert.deepEqual(x.byO.map((a) => a.key), ['تركي', 'إماراتي', 'عراقي']);
  assert.deepEqual(RP.cashUp(x), { cash: 63812345, card: 990500, scrap: 270480, back: 0, net: 63812345 - 270480 }, 'the scrap is paid in cash');
  assert.deepEqual(RP.cashUp(x, 1250000), { cash: 63812345, card: 990500, scrap: 270480, back: 1250000, net: 63812345 - 270480 - 1250000 }, 'INV.4b: and the cash paid back for sale returns');
  assert.deepEqual(RP.refunded([{ total: 1000000 }, { total: 250000 }]), { n: 2, total: 1250000 });
  { const q = RP.periodOf('custom', Date.now(), '2026-12-01', '2026-12-30'), r = RP.rangeMs(q); assert.equal(RP.returnsUrl(q), '/returns?from=' + r.from + '&to=' + r.to, 'the period by return time, bounded like /invoices'); }
  assert.deepEqual([RP.pct(x.wage, x.total), RP.pct(1, 0), RP.pct(1, 3)], ['2.2', null, '33.3']);
});

test('reports.ts exports csv() and lgCsv line for line, and its attention rows as V.rp', async () => {
  const dom = await oldApp(saved), s = rpState(); oldRp(dom, s);
  ev(dom, `window.__csv=[];window.Blob=class{constructor(p){window.__csv.push(p.join(''))}};URL.createObjectURL=()=>'blob:x';HTMLAnchorElement.prototype.click=function(){window.__dl=this.download}`);
  const p = RP.periodOf('today'), inv = RP.localInvoices(s, p);
  ev(dom, 'csv()'); assert.equal(ev(dom, '__csv[0]'), RP.csvText(RP.CSV_HEAD, RP.csvLines(inv)), 'csv(): every line, sales and scrap, quotes doubled');
  assert.equal(ev(dom, '__dl'), RP.csvName(p), 'the file name of one day');
  ev(dom, `LG_.rows=${JSON.stringify(inv)};LG_.from=${JSON.stringify(p.from)};LG_.to=${JSON.stringify(p.to)};lgCsv()`);
  assert.equal(ev(dom, '__csv[1]'), RP.csvText(RP.LG_HEAD, RP.lgLines(inv)), 'lgCsv(): the sale lines only');
  assert.equal(ev(dom, '__dl'), RP.csvName(p, true));
  assert.equal(RP.csvName({ kind: 'custom', from: '2026-01-01', to: '2026-01-31' }), 'dhahab-2026-01-01_2026-01-31.csv');
  // unconfirmed and attempts, as V.rp counts them
  const t = rpText(dom, ev(dom, 'V.rp()')).textContent, unc = RP.unconfirmed(s), at = RP.attempts(s, p);
  assert.ok(t.includes(`عمليات لم يؤكد فيها القبض (${unc.filter((a) => !a.done).length} بانتظار المراجعة)`), t);
  assert.deepEqual(unc.map((a) => [a.seq, a.done]), [[8, false], [7, true]], 'a CARD_REF attempt counts, a reviewed one is done');
  const labels = [...rpText(dom, ev(dom, 'V.rp()')).querySelectorAll('select option')].slice(1).map((o) => o.textContent);
  assert.deepEqual([at.all, at.labels], [2, ['بيع آجل/تقسيط', 'قبض غير مؤكد']], 'in the period: not the attempt three days ago, which the old day report still lists');
  assert.deepEqual(labels, [...at.labels, 'قطعة غير متاحة'], 'the old one lists all it read, the period aside');
  assert.deepEqual(RP.attempts(s, p, 'قبض غير مؤكد').rows.map((a) => a.seq), [7]);
  assert.equal(RP.attLabel({ det: 'بيع خاتم · لا رمز', t: 0, type: '', user: '' }), 'بيع خاتم', 'no code: the first part, as attLabel');
  // a queued review.mark marks it done, for this store only
  const op = (type, payload, sid = 'st1') => ({ op_id: 'o' + Math.random(), type, payload, t: 1, sid });
  assert.equal(RP.unconfirmed({ ...s, outbox: [op('review.mark', RP.reviewPayload(8))] }).find((a) => a.seq === 8).done, true);
  assert.equal(RP.unconfirmed({ ...s, outbox: [op('review.mark', { seq: 8 }, 'st2')] }).find((a) => a.seq === 8).done, false, 'another store\'s review does not count');
  // over the ID limit (aml_usd × usd_rate = 5,240,000): S-3 has no ID, S-2 is under it
  assert.equal(RP.amlLimit(s), 5240000);
  assert.deepEqual(RP.overLimit(s, inv), { n: 1, noId: 1 });
  assert.deepEqual(RP.overLimit(s, inv.map((i) => (i.no === 'S-3' ? { ...i, customer: { name: 'زيد', id_no: ' Z9 ' } } : i))), { n: 1, noId: 0 });
  assert.deepEqual(RP.overLimit(s, inv.map((i) => (i.no === 'S-1' ? { ...i, total: 5240000 } : i))).n, 2, 'at the limit counts, as total>=lim on the server');
  assert.deepEqual(RP.overLimit({ ...s, st: { ...s.st, aml_usd: 0 } }, inv).n, 0);
  const a = RP.attention(s, p, inv, 1);
  assert.deepEqual(a.map((r) => [r.text, r.tone, r.to]), [['1 قطعة غير موسومة', 'warn', '/inventory?f=unstamped'], ['2 محاولة ممنوعة في الفترة', 'bad', 'audit'], ['1 قبض غير مؤكد بانتظار المراجعة', 'bad', 'unconfirmed'], ['1 بيع فوق حد الهوية بلا هوية (بحسب الحد الحالي)', 'warn', 'compliance']]);
  const quiet = RP.attention({ ...s, au: [] }, p, [], 0);
  assert.deepEqual(quiet.map((r) => [r.tone, r.to]), [['ok', null], ['ok', null], ['ok', null], ['ok', null]]);
  assert.equal(RP.attention(s, p, inv.filter((i) => i.no !== 'S-3'), 0)[3].text, 'لا بيع فوق حد الهوية في الفترة');
  assert.equal(RP.attention(s, p, inv.map((i) => (i.no === 'S-3' ? { ...i, customer: { name: 'زيد', id_no: 'Z9' } } : i)), 0)[3].text, '1 بيع فوق حد الهوية · مكتملة (بحسب الحد الحالي)');
});

test('reports.ts filters the audit log as V.au, in the period', async () => {
  const dom = await oldApp(saved), s = rpState(); oldRp(dom, s);
  const rowsOf = () => { const el = rpText(dom, ev(dom, 'V.au()')); return { rows: [...el.querySelectorAll('tr')].slice(1).map((r) => [...r.children].map((c) => c.textContent)), n: el.textContent.match(/(\d+) سجل/)[1] }; };
  const p = RP.periodOf('today');
  for (const f of [{ t: '', u: '' }, { t: 'محاولة منع', u: '' }, { t: '', u: 'علي' }, { t: 'بيع', u: 'المالك' }]) {
    ev(dom, `AU_={t:${JSON.stringify(f.t)},u:${JSON.stringify(f.u)},a:${JSON.stringify(p.from)},b:${JSON.stringify(p.to)}}`);
    const o = rowsOf(), x = RP.auditRows(s, p, f);
    assert.deepEqual(o.rows, x.rows.map((a) => [FM.dt(a.t) + ' ' + FM.tm(a.t), a.type + (a.pend ? ' بانتظار المزامنة' : ''), a.user, a.det]), JSON.stringify(f));
    assert.equal(+o.n, x.n);
  }
  const all = RP.auditRows(s, { kind: 'custom', from: FM.ymd(rpDay(-3)), to: FM.ymd(rpDay(0)) }, { t: '', u: '' });
  assert.deepEqual([all.n, all.rows[0].pend, all.types, all.users], [6, true, ['بيع', 'محاولة منع', 'قبض غير مؤكد'], ['المالك', 'علي']], 'the queued one first, waiting to sync');
  const many = { ...s, auL: [], au: Array.from({ length: 250 }, (_, i) => ({ seq: i, t: rpDay(0, 12), type: 'بيع', user: 'x', det: '' })) };
  assert.deepEqual([RP.auditRows(many, p, { t: '', u: '' }).rows.length, RP.auditRows(many, p, { t: '', u: '' }).n], [200, 250], 'the newest 200 shown, all counted');
});

test('reports.ts periods, their source and the server\'s limit', () => {
  const now = new Date(2026, 11, 24, 15, 30).getTime();
  assert.deepEqual(RP.periodOf('today', now), { kind: 'today', from: '2026-12-24', to: '2026-12-24' });
  assert.deepEqual(RP.periodOf('month', now), { kind: 'month', from: '2026-12-01', to: '2026-12-24' });
  assert.deepEqual(RP.periodOf('custom', now, '2026-11-01', '2026-11-30'), { kind: 'custom', from: '2026-11-01', to: '2026-11-30' });
  const c = (from, to) => RP.periodProblem({ kind: 'custom', from, to }, now);
  assert.deepEqual([c('', '2026-12-01'), c('2026-12-01', 'x'), c('2026-12-02', '2026-12-01'), c('2026-12-01', '2026-12-25'), c('2025-12-23', '2026-12-24'), c('2025-12-24', '2026-12-24'), c('2026-12-24', '2026-12-24')],
    ['أدخل تاريخَي البداية والنهاية', 'أدخل تاريخَي البداية والنهاية', 'تاريخ البداية بعد تاريخ النهاية', 'تاريخ النهاية في المستقبل', 'الفترة أطول من سنة', null, null], 'a year of 366 days at most, as the server\'s range');
  assert.equal(RP.validDay('2026-02-30'), true, 'as dayStart: a date the browser rolls over is still a number');
  assert.equal(RP.validDay('2026-13-01'), false);
  assert.deepEqual([RP.validDay('2026-12'), RP.validDay(' 2026-12-01'), RP.validDay('2026-12-01T05')], [false, false, false], 'the date field\'s own form only');
  const p = RP.periodOf('custom', now, '2026-12-01', '2026-12-02'), r = RP.rangeMs(p);
  assert.deepEqual([r.from, r.to], [new Date(2026, 11, 1).getTime(), new Date(2026, 11, 2).getTime() + 864e5]);
  assert.equal(RP.invoicesUrl(p), '/invoices?from=' + r.from + '&to=' + r.to);
  assert.equal(RP.largeUrl(p), '/reports/large?from=' + r.from + '&to=' + r.to);
  const startedAgo = (h) => ({ kind: 'custom', from: FM.ymd(now - h * 3600e3), to: FM.ymd(now) });
  const day = (d) => new Date(d + 'T00:00:00').getTime();
  assert.equal(RP.onDevice({ kind: 'custom', from: FM.ymd(day('2026-12-18')), to: '2026-12-24' }, day('2026-12-18') + 6.5 * 864e5 - 1), true, 'under six and a half days, as inWin');
  assert.equal(RP.onDevice({ kind: 'custom', from: '2026-12-18', to: '2026-12-24' }, day('2026-12-18') + 6.5 * 864e5), false);
  assert.deepEqual([RP.onDevice(RP.periodOf('today', now), now), RP.onDevice(RP.periodOf('month', now), now), RP.onDevice(startedAgo(24), now)], [true, false, true]);
  const rows = (n) => Array.from({ length: n }, () => ({}));
  assert.deepEqual([RP.capped(rows(999)), RP.capped(rows(1000)), RP.CAP], [false, true, 1000]);
  assert.deepEqual([RP.withCapNote('a', false), RP.withCapNote('a', true)], ['a', 'a\n"تنبيه: تعرض الأرقام أول 1000 فاتورة في الفترة فقط. اختر فترة أقصر."'], 'a last line only when cut');
  const L = (over, goaml) => ({ no: 'S', type: 'sale', t: 1, total: 1, customer: null, over, goaml });
  assert.equal(RP.complianceBadge([L(true, null), L(true, { status: 'exported' }), L(false, null), L(true, null)]), 2, 'over the limit with no GoAML status');
  assert.deepEqual([RP.goamlProblem('  '), RP.goamlProblem('GA-1'), RP.goamlPayload('S-1'), RP.goamlPayload('S-1', ' GA-1 ')],
    ['أدخل رقم المرجع من منصة GoAML', null, { invoice_no: 'S-1', status: 'exported' }, { invoice_no: 'S-1', status: 'reported', ref: 'GA-1' }], 'as gaExport and gaMark');
  // the confirmations before what touches compliance: the months the server archives now, as archiveMonths (UTC months, 7 days after they end)
  const U = (y, m, d, h = 0) => Date.UTC(y, m - 1, d, h);
  assert.deepEqual([RP.lastArchivable(U(2026, 12, 8)), RP.lastArchivable(U(2026, 12, 7, 23)), RP.lastArchivable(U(2026, 1, 8)), RP.lastArchivable(U(2026, 1, 3)), RP.lastArchivable(U(2026, 3, 8))],
    ['2026-11', '2026-10', '2025-12', '2025-11', '2026-02'], 'at seven days after the month ends, and across a year');
  assert.equal(RP.archiveConfirm(U(2026, 12, 24)), 'أرشفة الأشهر المغلقة حتى 2026-11؟ يُنشئ الخادم نسخة محمية ببصمة لكل شهر فيه فواتير ولم يُؤرشف بعد، ولا تُحذف النسخة ولا تُعدَّل.');
  assert.equal(RP.goamlConfirm('S-9', ' GA-1 '), 'تسجيل العملية S-9 في سجل GoAML برقم المرجع GA-1؟ تُحفظ حالتها «سُجِّل» مع هذا الرقم في سجل الامتثال.');
});

// M3.7b.0: the analytics' base (web/src/app/analytics.ts) against V.an, sendWeekly, V.fc, sugPO, sgGo, recFb, V.wi, V.vz and V.ao in the real
// old interface (public/mods3.js), on one real analytics read: compute() on golden's full dataset, as golden/fixtures/analytics.json keeps it.
const AN = require('../web/src/app/analytics.ts');
const goldenAn = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, '../golden/fixtures/analytics.json'), 'utf8')).cases.find((c) => c.id === name).output.value;
const anFull = goldenAn('compute/full'), anEmpty = goldenAn('compute/full/branch=unknown-empties-invoices');
const anOrgs = [...new Set(anFull.reorder.map((r) => r.origin))].map((name) => ({ name, active: 1 }));
const anOps = () => ({ ...C.emptyOps(),
  suppliers: [{ id: 'sp-a', name: 'مورد الإمارات', active: true }, { id: 'sp-b', name: 'مورد تركيا', active: true }, { id: 'sp-z', name: 'مورد مغلق', active: false }],
  // po-a: the first order of need[0]'s category (after a line of the same origin and another carat); po-c: a later one of the same category
  // by a supplier with no actual cost; po-d: need[2]'s category in dinars, its rate not 1
  pos: (([r0, , r2]) => [
    { id: 'po-a', no: 'P-1', supplier_id: 'sp-b', currency: 'USD', fx_rate: 1312.5, lines: [{ w: 3, k: r0.k === 21 ? 18 : 21, origin: r0.origin, price: 99 }, { w: 10, k: r0.k, origin: r0.origin, price: 72.25 }], shipping: 0, fees: 0, due: '2030-01-01', status: 'open' },
    { id: 'po-c', no: 'P-2', supplier_id: 'sp-a', currency: 'USD', fx_rate: 1400, lines: [{ w: 5, k: r0.k, origin: r0.origin, price: 80 }], shipping: 0, fees: 0, due: '2030-01-01', status: 'open' },
    { id: 'po-d', no: 'P-3', supplier_id: 'sp-a', currency: 'IQD', fx_rate: 1310, lines: [{ w: 5, k: r2.k, origin: r2.origin, price: 150000 }], shipping: 0, fees: 0, due: '2030-01-01', status: 'open' },
  ])(anFull.reorder.filter((r) => r.trigger && r.suggest_qty_g > 0)),
  eval: { suppliers: [{ id: 'sp-a', name: 'مورد الإمارات', eff_cost_g: null }, { id: 'sp-b', name: 'مورد تركيا', eff_cost_g: 95000 }], workshops: [] } });
const anSyn = (() => {
  const one = anFull.reorder.find((r) => r.trigger && r.suggest_qty_g > 0);
  return { ...anFull,
    reorder: [...anFull.reorder, { ...one, cat: one.origin + '|18', k: 18, suggest_qty_g: 0 }],
    yoy: [...anFull.yoy, { m: '2026-07', total: 100, prev_total: 100 }],
    concentration: { ...anFull.concentration, stock: Array.from({ length: 7 }, (_, i) => ({ name: 'منشأ ' + i, pct: 20 - i, value: 1000 - i })) },
    baseline: [...anFull.baseline,
      { cat: 'المحلي|21', origin: 'المحلي', k: 21, daily_g: 0, avg_price_g: 90000, avg_cost_g: 10000, avg_wage_g: 5000, stock_g: 30, cover_days: null },
      { cat: 'المحلي|18', origin: 'المحلي', k: 18, daily_g: 2, avg_price_g: 80000, avg_cost_g: 70000, avg_wage_g: 6000, stock_g: 5, cover_days: null }] };
})();
const anState = (over = {}) => wkState({ an: anFull, an_b: '', _t_an: Date.now(), brSel: '', orgs: anOrgs, ops: anOps(), st: { name: 'متجر', currency: 'د.ع', manager_wa: '9647701234567' }, ...over });
const oldAn = (dom, s, view = 'an') => { oldSet(dom, s); ev(dom, `D.an=${JSON.stringify(s.an)};D.an_b='';D._t_an=Date.now();D.brSel='';D.ops=${JSON.stringify(s.ops)};D._t_ops=Date.now();D.orgs=${JSON.stringify(s.orgs)};D.st=${JSON.stringify(s.st)};window.open=(u)=>{window.__open=u};toast=(m)=>{window.__toast=m};go(${JSON.stringify(view)})`); };
const anHtml = (dom, v) => rpText(dom, ev(dom, `V.${v}()`));
const anMoney = (n) => FM.f(n) + ' د.ع';
const cardsOf = (el) => [...el.querySelectorAll('.grid .card')].map((c) => [...c.children].map((x) => x.textContent));
const tableOf = (el, h3) => { const c = [...el.querySelectorAll('.card')].find((x) => x.querySelector('h3')?.textContent.startsWith(h3)); return [...c.querySelectorAll('tr')].slice(1).map((r) => [...r.children].map((x) => x.textContent)); };

test('analytics.ts shows what V.an shows from one analytics read: the cards, turnover, aging, margins, months, year on year and concentration', async () => {
  const dom = await oldApp(saved), s = anState(); oldAn(dom, s);
  const el = anHtml(dom, 'an'), r = AN.readOf(s), a = r.an, c = AN.cards(a);
  assert.deepEqual(cardsOf(el), [
    ['آخر شهر مسجَّل', anMoney(c.last.total), c.last.m + ' · ' + I.g(c.last.grams) + ' غ'],
    ['مخزون ميت (+180 يوم)', anMoney(c.dead), c.deadN + ' قطعة'],
    ['أصناف تحتاج شراءً الآن', String(c.trig), c.red + ' على وشك النفاد'],
    ['تنبيهات شذوذ', String(c.anomalies)]], 'the four cards');
  assert.deepEqual([c.trig, c.red, c.anomalies, c.deadN], [a.reorder.filter((x) => x.trigger).length, a.turnover.filter((x) => x.level === 'red').length, 9, 5]);
  assert.ok(el.querySelector('pre.rp').textContent === a.weekly.text, 'the weekly text as the server wrote it');
  assert.deepEqual(tableOf(el, 'دوران المخزون'), a.turnover.map((t) => [t.origin + ' ع' + t.k, String(t.sold_g), String(t.stock_g), t.turnover === null ? '—' : t.turnover + '×', t.cover_days === null ? '—' : String(t.cover_days), AN.levelOf(t.level)[0], anMoney(t.stock_value)]), 'turnover row for row');
  assert.deepEqual([AN.levelOf('red'), AN.levelOf('yellow'), AN.levelOf('normal'), AN.catName('التركي|21')], [['نفاد قريب', 'bad'], ['مخزون زائد/راكد', 'warn'], ['طبيعي', ''], 'التركي ع21']);
  // aging and months: the same bars, the same widths
  const card = (h3) => [...el.querySelectorAll('.card')].find((x) => x.querySelector('h3')?.textContent.startsWith(h3));
  // L16: the width as the DOM writes it back (jsdom 31 keeps six significant digits, as browsers round too)
  const css = (w) => { const i = el.ownerDocument.createElement('i'); i.style.width = w; return i.style.width; };
  const bars = (h3) => [...card(h3).querySelectorAll(':scope > .it')].filter((x) => x.querySelector('.bar')).map((x) => [x.children[0].textContent, x.querySelector('.bar').style.width, x.children[2].textContent]);
  const mA = AN.maxOf(a.aging.map((x) => x.value));
  assert.deepEqual(bars('أعمار المخزون'), a.aging.map((x) => [x.label + ' يوم', css(AN.barPct(x.value, mA) + '%'), `${x.count} قطعة · ${I.g(x.grams)}غ · ${FM.f(x.value)}`]));
  const ms = AN.months(a), mM = AN.maxOf(ms.map((x) => x.total));
  assert.deepEqual(bars('الموسمية'), ms.map((x) => [x.m, css(AN.barPct(x.total, mM) + '%'), FM.f(x.total) + (x.occ.length ? ' · ' + x.occ.join('، ') : '')]), 'the last 14 months');
  assert.equal(ms.length, 14);
  assert.deepEqual(tableOf(el, 'الموسمية'), AN.yoyRows(a).map((x) => [x.m, FM.f(x.total), FM.f(x.prev_total), I.g(x.change) + '%']), 'year on year, the last 8');
  assert.deepEqual(AN.yoyRows(a).map((x) => x.up), a.yoy.slice(-8).map((x) => x.total >= x.prev_total));
  assert.deepEqual(tableOf(el, 'هامش الربح'), a.margins.map((x) => [x.origin, String(x.grams), FM.f(x.avg_price_g), FM.f(x.avg_cost_g), FM.f(x.net_g), x.margin_pct + '%' + (x.est ? ' تقديري' : ''), x.prev_net_g === null ? '—' : FM.f(x.prev_net_g)]));
  // concentration: four groups, the first five of each
  const cc = card('مخاطر التركّز'), heads = [...cc.querySelectorAll('h3')].slice(1).map((h) => h.textContent);
  assert.deepEqual(heads, AN.concentration(a).map(([t]) => t));
  assert.deepEqual([...cc.querySelectorAll('.it')].map((x) => [x.children[0].textContent, x.children[2].textContent]), AN.concentration(a).flatMap(([, xs]) => xs.map((x) => [x.name, x.pct + '%'])));
  assert.deepEqual([...cc.querySelectorAll('.al.warn')].map((x) => x.textContent), a.concentration.alerts);
  // the dead stock: the first 8 rows
  assert.equal([...card('أعمار المخزون').querySelectorAll(':scope > .it')].filter((x) => !x.querySelector('.bar')).length, Math.min(8, a.dead.length));
  // a read of the empty branch: nothing fails, no month card
  const e = AN.cards(anEmpty);
  assert.deepEqual([e.last, e.trig, AN.months(anEmpty), AN.yoyRows(anEmpty), AN.needs(anEmpty)], [null, 0, [], [], []]);
  assert.deepEqual([AN.barPct(0, 0), AN.barPct(1, 1000), AN.barPct(5, 10), AN.maxOf([]), AN.maxOf([0, -3])], [2, 2, 50, 1, 1]);
  // a triggered row with nothing to order counts in the card and is no suggestion; an equal year is up; five of seven origins
  const sy = anState({ an: anSyn }); oldAn(dom, sy);
  const e2 = anHtml(dom, 'an'), c2 = AN.cards(anSyn);
  assert.equal(cardsOf(e2)[2][1], String(c2.trig));
  assert.equal(c2.trig, AN.needs(anSyn).length + 1);
  oldAn(dom, sy, 'fc'); assert.equal(anHtml(dom, 'fc').querySelector('h3').textContent, `اقتراحات الشراء (${AN.needs(anSyn).length})`);
  const eq = AN.yoyRows(anSyn).at(-1), eqOld = [...rpText(dom, ev(dom, 'V.an()')).querySelectorAll('tr')].find((r) => r.children[0].textContent === '2026-07').children[3].querySelector('b').getAttribute('style');
  assert.deepEqual([eq.up, eq.change, eqOld], [true, 0, 'color:var(--ok)'], 'an equal year is up, as total>=prev_total');
  const sc = [...rpText(dom, ev(dom, 'V.an()')).querySelectorAll('.card')].find((x) => x.querySelector('h3')?.textContent.startsWith('مخاطر التركّز'));
  assert.deepEqual([...sc.querySelectorAll('.it')].slice(0, 5).map((x) => x.children[0].textContent), AN.concentration(anSyn)[0][1].map((x) => x.name));
  assert.equal(AN.concentration(anSyn)[0][1].length, 5, 'the first five of seven');
});

test('analytics.ts reads /analytics as ensure() does, for the chosen branch, and never shows another branch\'s read', async () => {
  const calls = [], api = async (m, p) => { calls.push(m + ' ' + p); if (p.includes('fail')) throw new C.ApiError('فرع غير صالح', 400, 'BAD'); if (p.includes('net')) throw new C.ApiError('net', 0, '', true); return { body: { ...anFull, generated: 7 }, next: null }; };
  const mk = (over) => memStorage({ [C.KEY]: JSON.stringify({ ...C.defaults(), auth: { token: 't', store_id: 'st1', user: { name: 'م', role: 'owner' } }, ...over }) });
  let st = mk({ brSel: '' }), t = 1000;
  assert.equal(await AN.pullAnalytics(st, api, false, () => t), null);
  let s = C.load(st);
  assert.deepEqual([calls, s.an.generated, s.an_b, s._t_an, s._e_an, s._n_an], [['GET /analytics'], 7, '', 1000, '', null], 'as ensure: an, _t_an, _e_an, _n_an; and an_b with it');
  t = 1000 + 59999; await AN.pullAnalytics(st, api, false, () => t); assert.equal(calls.length, 1, 'under 60 seconds: not read again');
  t = 1000 + 60000; await AN.pullAnalytics(st, api, false, () => t); assert.equal(calls.length, 2, 'at 60 seconds: read again');
  await AN.pullAnalytics(st, api, true, () => t); assert.equal(calls.length, 3, 'forced');
  // another branch: the read is not shown, and is read again at once, with ?branch=
  st = mk({ brSel: 'بغداد', an: anFull, an_b: '', _t_an: 5 });
  assert.equal(AN.readOf(C.load(st)), null, 'a read of another branch is not shown');
  assert.equal(AN.due(C.load(st), 6), true);
  await AN.pullAnalytics(st, api, false, () => 10);
  assert.equal(calls.at(-1), 'GET /analytics?branch=' + encodeURIComponent('بغداد'));
  assert.deepEqual([C.load(st).an_b, AN.readOf(C.load(st)).t], ['بغداد', 10]);
  // refused: the message kept, the old read kept, tried again after 8 seconds; offline: it throws and the old read stays
  st = mk({ brSel: 'fail', an: anFull, an_b: 'fail', _t_an: 1 });
  assert.equal(await AN.pullAnalytics(st, api, true, () => 100000), 'فرع غير صالح');
  s = C.load(st); assert.deepEqual([s._e_an, s._t_an, s.an.generated], ['فرع غير صالح', 100000 - 60000 + 8000, anFull.generated]);
  st = mk({ brSel: 'net', an: anFull, an_b: 'net', _t_an: 1, _e_an: 'x' });
  await assert.rejects(AN.pullAnalytics(st, api, true, () => 100000), (e) => e.net);
  s = C.load(st); assert.deepEqual([s._e_an, s._t_an, AN.readOf(s).an.generated], ['x', 48000, anFull.generated], 'offline: the last read is still shown');
  // a seller reads nothing; with no session nothing
  const n = calls.length;
  await AN.pullAnalytics(mk({ auth: { token: 't', store_id: 'st1', user: { name: 'ب', role: 'seller' } } }), api, true);
  await AN.pullAnalytics(mk({ auth: null }), api, true);
  assert.equal(calls.length, n);
  // the branch changed while it read: nothing written
  st = mk({ brSel: '' });
  await AN.pullAnalytics(st, async () => { C.update(st, (x) => { x.brSel = 'other'; }); return { body: anFull, next: null }; }, true);
  assert.equal(C.load(st).an, null);
  assert.deepEqual([AN.tabsOf({ auth: { user: { role: 'owner' } } }), AN.tabsOf({ auth: { user: { role: 'accountant' } } }), AN.tabsOf({ auth: { user: { role: 'seller' } } })], [['an', 'fc', 'wi', 'vz', 'ao', 'ai'], ['an', 'fc', 'vz'], []], 'as NAV in mods1.js');
  const nav = await (async () => { const dom = await oldApp(saved); return JSON.parse(ev(dom, "JSON.stringify({o:NAV.owner.find(g=>g[0]==='التحليلات')[1],a:NAV.accountant.find(g=>g[0]==='التحليلات')[1],s:NAV.seller.some(g=>g[0]==='التحليلات')})")); })();
  assert.deepEqual(nav, { o: AN.tabsOf({ auth: { user: { role: 'owner' } } }), a: AN.tabsOf({ auth: { user: { role: 'accountant' } } }), s: false });
});

test('sendWeekly() queues what sendWeekly() queues and opens the same WhatsApp link; what wa.queue refuses is refused before the queue', async () => {
  const dom = await oldApp(saved), s = anState(); oldAn(dom, s);
  const old = JSON.parse(ev(dom, 'sendWeekly();JSON.stringify({ops:D.outbox.slice(-2),au:D.auL.slice(0,2).map(x=>[x.type,x.det]),open:window.__open})'));
  const storage = newStorage(s), link = AN.sendWeekly(storage, s, anFull.weekly.text, old.ops[0].payload.id), n = C.load(storage);
  assert.deepEqual(n.outbox.map((o) => [o.type, o.payload]), old.ops.map((o) => [o.type, o.payload]), 'wa.queue then wa.mark, the same id');
  assert.deepEqual(n.auL.map((x) => [x.type, x.det]), old.au, 'the same device log');
  assert.equal(link, old.open, 'the same link');
  // no number: the old message; a bad number or a too long text: the server's
  oldAn(dom, { ...s, st: { ...s.st, manager_wa: '' } });
  ev(dom, 'sendWeekly()'); assert.equal(AN.weeklyProblem({ ...s, st: { ...s.st, manager_wa: '' } }, 'x'), ev(dom, '__toast'));
  assert.deepEqual([AN.weeklyProblem({ ...s, st: { manager_wa: '1234567' } }, 'x'), AN.weeklyProblem({ ...s, st: { manager_wa: '1234567890123456' } }, 'x'), AN.weeklyProblem(s, 'x'.repeat(1501)), AN.weeklyProblem(s, '  '), AN.weeklyProblem(s, 'x'.repeat(1500))],
    ['رقم واتساب غير صالح', 'رقم واتساب غير صالح', 'نص الرسالة مطلوب (حتى 1500 حرف)', 'نص الرسالة مطلوب (حتى 1500 حرف)', null]);
  assert.throws(() => AN.sendWeekly(newStorage(s), { ...s, auth: { ...s.auth, user: { name: 'م', role: 'accountant' } } }, 'x'), /للمالك وحده/, 'the server refuses it to the accountant');
  const empty = newStorage(s); assert.throws(() => AN.sendWeekly(empty, s, 'x'.repeat(1501)), /1500/); assert.equal(C.load(empty).outbox.length, 0, 'nothing queued');
});

test('analytics.ts lists the purchase suggestions as V.fc, fills the order as sugPO and queues what sgGo() and recFb() queue', async () => {
  const dom = await oldApp(saved), s = anState(); oldAn(dom, s, 'fc');
  const el = anHtml(dom, 'fc'), need = AN.needs(anFull);
  assert.equal(el.querySelector('h3').textContent, `اقتراحات الشراء (${need.length})`);
  const rows = [...el.querySelector('.card').querySelectorAll(':scope > .it')];
  assert.deepEqual(rows.map((r) => r.querySelector('b').textContent), need.map((r) => r.origin + ' عيار ' + r.k));
  assert.deepEqual(rows.map((r) => r.querySelector('.tag').textContent), need.map((r) => (r.critical ? 'حرج' : 'وصل نقطة الطلب')));
  assert.deepEqual(rows.map((r) => /المورد الأفضل تكلفة: (.+)$/.exec(r.querySelector('.k').textContent)?.[1] ?? null), need.map((r) => AN.bestSupplier(s, r.cat)?.name ?? null), 'the best supplier: an actual cost and an order of this category');
  assert.equal(AN.bestSupplier(s, need[0].cat).id, 'sp-b');
  assert.deepEqual(tableOf(el, 'توقع'), anFull.forecast.map((x) => [x.origin + ' ع' + x.k, String(x.f), `${x.lo} – ${x.hi}`, x.acc === null ? '—' : x.acc + '%', AN.methodOf(x.method), String(x.n)]), 'the forecast, with the method by name');
  assert.deepEqual([AN.methodOf('holt'), AN.methodOf('mean'), AN.methodOf('x')], ['هولت (اتجاه)', 'متوسط', 'متوسط']);
  // sugPO: the last price of the category, its supplier, currency and rate; else today's price in dinars, the first supplier
  for (const i of [0, 1, 2]) {
    oldAn(dom, s, 'fc');
    const o = JSON.parse(ev(dom, `sugPO(${i});JSON.stringify(['#sg_s','#sg_w','#sg_c','#sg_fx','#sg_p','#sg_d'].map(x=>$(x).value))`)), fm = AN.poDraft(s, need[i]);
    assert.deepEqual([fm.supplier_id, fm.lines[0].w, fm.currency, fm.fx, fm.lines[0].price, fm.due], o, 'the order of suggestion ' + i);
    const old = JSON.parse(ev(dom, 'sgGo();JSON.stringify({ops:D.outbox.slice(-2),au:D.auL.slice(0,2).map(x=>[x.type,x.det]),t:D._t_an})'));
    const st = newStorage(s), p = AN.approvePo(st, s, need[i].cat, fm, old.ops[0].payload.id), n = C.load(st);
    assert.deepEqual(n.outbox.map((x) => [x.type, x.payload]), old.ops.map((x) => [x.type, x.payload]), 'po.create then rec.feedback, as sgGo');
    assert.deepEqual([n.auL.map((x) => [x.type, x.det]), n._t_an, old.t], [old.au, 0, 0], 'the same device log; the analytics read again');
    assert.deepEqual(p, old.ops[0].payload);
  }
  assert.deepEqual(AN.poDraft(s, need[0]).lines[0], { origin: need[0].origin, k: need[0].k, w: String(need[0].suggest_qty_g), price: '72.25' }, 'the first order of this category and carat; the price in the currency, not rounded');
  assert.deepEqual([AN.poDraft(s, need[0]).supplier_id, AN.poDraft(s, need[0]).fx, AN.poDraft(s, need[1]).supplier_id, AN.poDraft(s, need[1]).currency, AN.poDraft(s, need[2]).currency, AN.poDraft(s, need[2]).fx], ['sp-b', '1312.5', 'sp-a', 'IQD', 'IQD', '1'], 'in dinars the rate is 1, as sugPO');
  assert.equal(AN.poDraft({ ...s, ops: { ...anOps(), suppliers: [{ id: 'sp-z', name: 'x', active: false }] } }, need[0]), null, 'no active supplier: the old message');
  assert.equal(AN.NO_SUPPLIER, 'أضف مورداً أولاً من تبويب الموردون');
  // what po.create refuses is refused before the queue, and nothing is written
  const st = newStorage(s), bad = { ...AN.poDraft(s, need[1]), lines: [{ ...AN.poDraft(s, need[1]).lines[0], price: '0' }] };
  assert.throws(() => AN.approvePo(st, s, need[1].cat, bad), /أكمل وزن وسعر كل بند/);
  assert.equal(C.load(st).outbox.length, 0, 'not even the feedback');
  // recFb: rejected, the same operation
  oldAn(dom, s, 'fc');
  const fb = JSON.parse(ev(dom, `recFb(${JSON.stringify(need[0].cat)},false);JSON.stringify({op:D.outbox.at(-1),au:[D.auL[0].type,D.auL[0].det]})`)), st2 = newStorage({ ...s, _t_an: 5 });
  AN.feedback(st2, s, need[0].cat, false);
  assert.deepEqual([C.load(st2).outbox[0].type, C.load(st2).outbox[0].payload, [C.load(st2).auL[0].type, C.load(st2).auL[0].det], C.load(st2)._t_an], [fb.op.type, fb.op.payload, fb.au, 0]);
  const acc = { ...s, auth: { ...s.auth, user: { name: 'م', role: 'accountant' } } };
  assert.throws(() => AN.feedback(newStorage(acc), acc, 'x|21', true), /للمالك وحده/);
  assert.throws(() => AN.approvePo(newStorage(acc), acc, need[0].cat, AN.poDraft(acc, need[0])), /للمالك وحده/);
});

test('whatIf() gives what V.wi gives for its three scenarios, with fractions in the assumptions', async () => {
  const dom = await oldApp(saved);
  for (const an of [anFull, anSyn]) {
    const s = anState({ an }); oldAn(dom, s, 'wi');
    const res = (sc, pct, el, org) => { ev(dom, `WI_=${JSON.stringify({ sc, pct, el, org })}`); return [...rpText(dom, ev(dom, 'V.wi()')).querySelector('#wi_r').children].map((x) => x.textContent); };
    const cmp = (t, a, b) => `${t}${anMoney(a)} ← ${anMoney(b)} (${I.g(AN.change(a, b))}%)`;
    for (const [pct, el] of [[10, -0.5], [-12.5, -1.25], [0, 0], [33, 0.4], [400, -20]]) {
      const x = AN.whatIf(an, 'wage', pct, el, '');
      assert.deepEqual(res('wage', pct, el, ''), [cmp('الإيراد المتوقع (30 يوماً)', ...x.rev), cmp('الربح المتوقع (30 يوماً)', ...x.profit)], `wage ${pct}% at ${el}`);
    }
    for (const pct of [10, 7.5, 0]) {
      const x = AN.whatIf(an, 'scrap', pct, 0, ''), [bd, tot] = res('scrap', pct, 0, '');
      assert.equal(bd, `كسر مشترى آخر 30 يوماً${I.g(x.grams)} غ بسعر ${FM.f(x.price)}الوفر من خفض السعر ${pct}%+${anMoney(x.save)}انخفاض متوقع في حجم الكسر (مرونة العرض 0.5)−${I.g(x.lostG)} غربح ضائع تقديري على المبيعات المرتبطة−${anMoney(x.lostProfit)}`, 'scrap ' + pct);
      assert.equal(tot, 'الأثر الصافي' + anMoney(x.net));
    }
    const orgs = AN.originsOf(an);
    assert.deepEqual(orgs, JSON.parse(ev(dom, 'JSON.stringify([...new Set(D.an.baseline.map(x=>x.origin))])')));
    for (const org of orgs) {
      const x = AN.whatIf(an, 'stop', 0, 0, org), [bd] = res('stop', 10, -0.5, org);
      assert.equal(bd, `أصناف ${org}${x.n}إيراد ضائع خلال 30 يوماً (نفاد المخزون)−${anMoney(x.lostRev)}ربح ضائع−${anMoney(x.lostProfit)}رأس مال لا يُصرف على الشراء (مخزون حالي بالتكلفة)${anMoney(x.freed)}`, 'stop ' + org);
    }
  }
  assert.ok(AN.originsOf(anSyn).includes('المحلي'), 'a row with no sales and no cover');
  const w = AN.whatIf(anSyn, 'wage', 400, -20, '');
  assert.ok(w.rev[1] < w.rev[0], 'a large rise sells less, never below zero');
  assert.deepEqual(AN.whatIf(anEmpty, 'wage', 10, -0.5, ''), { sc: 'wage', rev: [0, 0], profit: [0, 0] });
  assert.deepEqual(AN.whatIf(anEmpty, 'stop', 10, -0.5, 'x'), { sc: 'stop', n: 0, lostRev: 0, lostProfit: 0, freed: 0 });
  assert.deepEqual([AN.change(0, 5), AN.change(100, 125)], [0, 25]);
  assert.deepEqual([AN.wiNum('12.5'), AN.wiNum(''), AN.wiNum('x'), AN.wiNum('-0.5', 9), AN.wiNum(' ', 9)], [12.5, 0, 0, -0.5, 9], 'a fraction kept, empty or not a number the fallback');
  assert.deepEqual(AN.SCENARIOS.map(([k]) => k), ['wage', 'scrap', 'stop']);
  assert.ok(OLD.read('mods3.js').includes(`let WI_={sc:'${AN.WI_DEFAULT.sc}',pct:${AN.WI_DEFAULT.pct},el:${AN.WI_DEFAULT.el},org:''}`), 'the old defaults');
  assert.match(AN.WI_NOTE, /تقدير/); assert.match(AN.WI_NOTE, /لا يُكتب/);
});

test('heat(), flow() and the year bars give what V.vz draws, for each filter', async () => {
  const dom = await oldApp(saved), s = anState(); oldAn(dom, s, 'vz');
  for (const [o, k] of [['', ''], ['التركي', ''], ['', '21'], ['السعودي', '9'], ['لا', '']]) {
    ev(dom, `VZ_=${JSON.stringify({ o, k })}`);
    const el = rpText(dom, ev(dom, 'V.vz()')), h = AN.heat(anFull, o, k);
    const rects = [...el.querySelectorAll('#svg_heat rect')].map((r) => [r.getAttribute('opacity'), r.querySelector('title').textContent]);
    assert.deepEqual(rects, h.cats.flatMap((c) => h.months.map((m) => { const v = h.value(m, c); return [String(h.opacity(v)), `${m.m} · ${c} · ${v} غ`]; })), `heat ${o}|${k}`);
    assert.deepEqual([...el.querySelectorAll('#svg_heat text')].slice(h.months.length).map((t) => t.textContent), h.cats.map(AN.catName), 'the row labels');
  }
  const el = rpText(dom, ev(dom, 'V.vz()')), fl = AN.flow(anFull);
  assert.deepEqual([...el.querySelectorAll('#svg_wf text')].filter((_, i) => i % 2).map((t) => t.textContent), [fl.revenue, fl.cost, fl.profit].map((v) => FM.f(Math.abs(v))), 'revenue, cost, profit');
  assert.ok(el.textContent.includes('منها مصنعية ' + anMoney(fl.wage)));
  assert.deepEqual([...el.querySelectorAll('#svg_yoy rect')].map((r) => r.getAttribute('height')), AN.yoyRows(anFull).flatMap((x) => { const my = AN.maxOf(AN.yoyRows(anFull).flatMap((y) => [y.total, y.prev_total])); return [String((x.prev_total / my) * 90), String((x.total / my) * 90)]; }), 'last year then this year, the last 8');
  assert.deepEqual([...el.querySelectorAll('select')[0].options].slice(1).map((x) => x.value), AN.vzOrigins(anFull));
  assert.deepEqual([AN.heat(anEmpty).cats, AN.flow(anEmpty)], [[], { revenue: 0, cost: 0, wage: 0, profit: 0 }]);
});

test('anomalies() and the recommendations as V.ao; ask() as aiAsk, against the real /assistant', async () => {
  const dom = await oldApp(saved), s = anState(); oldAn(dom, s, 'ao');
  const el = rpText(dom, ev(dom, 'V.ao()')), its = [...el.querySelectorAll('.card')[0].querySelectorAll('.it')];
  assert.deepEqual(its.map((x) => [x.querySelector('.tag').textContent, x.querySelector('b').textContent, x.querySelector('.k').textContent]), AN.anomalies(anFull).map((a) => [AN.anomalyOf(a.type)[0], a.title, a.detail]));
  assert.deepEqual(its.map((x) => x.querySelector('.tag').className.trim()), AN.anomalies(anFull).map((a) => ('tag ' + ({ bad: 'b', warn: 'w', '': '' })[AN.anomalyOf(a.type)[1]]).trim()), 'the same tone: bad is b, warn is w');
  assert.equal(AN.anomalies({ anomalies: Array.from({ length: 40 }, (_, i) => ({ type: 'error', title: '' + i, detail: '', t: 0 })) }).length, 30, 'the first 30');
  const recs = [...el.querySelectorAll('.card')[1].querySelectorAll('.it')];
  assert.deepEqual(recs.map((x) => x.querySelector('b').textContent + '|' + x.querySelector('.tag').textContent), anFull.recs.map((r) => `${r.origin} عيار ${r.k}|درجة ${r.score}`));
  assert.equal(AN.AI_HELLO, JSON.parse(ev(dom, 'JSON.stringify(AI_.log[0].t)')));
  // ask(): refused before the request; offline as aiAsk; the server's answer otherwise
  const token = C.load(memStorage({ [C.KEY]: saved })).auth.token, api = C.createApi(nodeFetch, () => token, base), seen = [];
  const bodies = [], spy = async (m, p, b) => { seen.push(p); bodies.push(b); return api(m, p, b); };
  assert.deepEqual([await AN.ask(spy, '   '), await AN.ask(spy, 'x'.repeat(300)), seen], ['اكتب سؤالاً قصيراً', 'اكتب سؤالاً قصيراً', []], 'no request');
  const direct = await (await fetch(base + '/assistant', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ q: 'كم أمانة مفتوحة؟' }) })).json();
  assert.equal(await AN.ask(spy, '  كم أمانة مفتوحة؟ '), direct.text, 'the server\'s own words, the question trimmed');
  assert.deepEqual(bodies.at(-1), { q: 'كم أمانة مفتوحة؟' }, 'sent trimmed, as aiAsk');
  assert.ok(direct.text.length > 0);
  assert.equal(await AN.ask(spy, 'x'.repeat(299)), (await api('POST', '/assistant', { q: 'x'.repeat(299) })).body.text, '299 is short enough');
  assert.equal(await AN.ask(async () => { throw new C.ApiError('net', 0, '', true); }, 'كم؟'), 'يتطلب اتصالاً بالإنترنت');
  assert.equal(await AN.ask(async () => { throw new C.ApiError('غير مسموح', 403, 'FORBIDDEN'); }, 'كم؟'), 'غير مسموح');
  await assert.rejects(api('POST', '/assistant', { q: '   ' }), (e) => e.message === 'اكتب سؤالاً قصيراً', 'the same message as the server');
});
