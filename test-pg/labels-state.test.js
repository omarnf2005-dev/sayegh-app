'use strict';
// M3.4c.2 (docs/migration-plan.md «M3.4c: PR plan», decision 4): the labels state on the device (web/src/labels/state.ts), with no
// browser and no database: run with test:pg (separate from the 412). What it proves:
//  1. before any read for the store of the session: the default, off, and labelsRead is false; a read saved for another store is not
//     this store's;
//  2. pullLabels reads every page of GET /labels (?after= from x-next-cursor) into dhahab_labels_v1 when labels are on, the first
//     page alone when they are off, for the store of the session,
//     and writes nothing when the session changed store during the read;
//  3. labelsOf lays the queued operations of this store over what was read, in order: labels.set (only the values the server accepts)
//     and label.printed (one more per piece, a piece twice in one operation once); another store's operations are ignored.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const C = require('../web/src/client/index.ts');
const L = require('../web/src/labels/state.ts');

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const login = (s, store, name = 'أحمد') => C.applyLogin(s, { token: 't', store_id: store, store_name: 'م', user: { name, role: 'owner' } });
const DEF = { on: false, size: '40x25', code: 'auto', dpi: 203, dx: 0 };

test('before a read: the default, off; another store\'s saved labels are not this store\'s', () => {
  const s = mem(); login(s, 'S1');
  assert.deepEqual(L.labelsOf(s), { sid: 'S1', settings: DEF, printed: {} });
  assert.equal(L.labelsRead(s), false);
  s.setItem(L.LKEY, JSON.stringify({ sid: 'S2', settings: { ...DEF, on: true }, printed: { a: { t: 1, n: 1, by: 'x' } } }));
  assert.deepEqual(L.labelsOf(s).settings, DEF); assert.equal(L.labelsRead(s), false);
  s.setItem(L.LKEY, '{not json'); assert.deepEqual(L.labelsOf(s).settings, DEF, 'a broken value is no read');
});

test('pullLabels: every page, for the store of the session; nothing written when the store changed during the read', async () => {
  const s = mem(); login(s, 'S1');
  const seen = [];
  const pages = { '/labels': [{ settings: { on: true, size: '72x10', code: 'qr', dpi: 300, dx: -7 }, printed: [{ item_id: 'a', t: 5, n: 2, by: 'علي' }] }, 'c1'],
    '/labels?after=c1': [{ settings: { on: true, size: '72x10', code: 'qr', dpi: 300, dx: -7 }, printed: [{ item_id: 'b', t: 6, n: 1, by: 'أحمد' }] }, null] };
  const api = async (m, p) => { seen.push(m + ' ' + p); const [body, next] = pages[p]; return { body, next }; };
  await L.pullLabels(s, api);
  assert.deepEqual(seen, ['GET /labels', 'GET /labels?after=c1']);
  assert.deepEqual(JSON.parse(s.getItem(L.LKEY)), { sid: 'S1', settings: { on: true, size: '72x10', code: 'qr', dpi: 300, dx: -7 },
    printed: { a: { t: 5, n: 2, by: 'علي' }, b: { t: 6, n: 1, by: 'أحمد' } } });
  assert.equal(L.labelsRead(s), true);
  const s2 = mem(); login(s2, 'S1');
  await L.pullLabels(s2, async (m, p) => { login(s2, 'S9'); const [body, next] = pages[p]; return { body, next }; });
  assert.equal(s2.getItem(L.LKEY), null, 'the session moved to another store: nothing written');
  const s3 = mem(); await L.pullLabels(s3, async () => assert.fail('no request without a session'));
  // off: the first page alone, even with a cursor (no heavy sync for a store that does not use labels)
  const s4 = mem(); login(s4, 'S1'); const seen4 = [];
  await L.pullLabels(s4, async (m, p) => { seen4.push(p); return { body: { settings: { on: false, size: '40x25', code: 'auto', dpi: 203, dx: 0 }, printed: [{ item_id: 'a', t: 1, n: 1, by: 'x' }] }, next: 'c1' }; });
  assert.deepEqual(seen4, ['/labels'], 'off: one page');
  assert.deepEqual(Object.keys(JSON.parse(s4.getItem(L.LKEY)).printed), ['a']);
});

test('labelsOf: the queued operations of this store over what was read, in order', () => {
  const s = mem(); login(s, 'S1');
  s.setItem(L.LKEY, JSON.stringify({ sid: 'S1', settings: DEF, printed: { a: { t: 5, n: 2, by: 'علي' } } }));
  C.enqueue(s, 'labels.set', { on: true, size: '50x30' });
  C.enqueue(s, 'labels.set', { code: 'qr', dpi: 300, dx: 30, size: 'nope', on: 2 });
  C.enqueue(s, 'labels.set', { dx: 31, dpi: 204, code: 'ean' });
  C.enqueue(s, 'label.printed', { item_ids: ['a', 'b', 'a'] });
  C.enqueue(s, 'label.printed', { item_ids: ['b'] });
  login(s, 'S2'); C.enqueue(s, 'labels.set', { on: false }); C.enqueue(s, 'label.printed', { item_ids: ['a'] }); login(s, 'S1');
  const x = L.labelsOf(s);
  assert.deepEqual(x.settings, { on: true, size: '50x30', code: 'qr', dpi: 300, dx: 30 }, 'only the values the server accepts');
  assert.deepEqual(Object.fromEntries(Object.entries(x.printed).map(([k, v]) => [k, v.n])), { a: 3, b: 2 }, 'one more per operation, another store ignored');
  assert.equal(x.printed.b.by, 'أحمد');
  const o = mem(); login(o, 'S1'); C.enqueue(o, 'labels.set', { on: 2 }); C.enqueue(o, 'labels.set', { on: 'yes' });
  assert.equal(L.labelsOf(o).settings.on, false, 'a value the server refuses does not turn it on');
  C.enqueue(o, 'labels.set', { on: 1 }); assert.equal(L.labelsOf(o).settings.on, true, '1 turns it on, as the server');
});
