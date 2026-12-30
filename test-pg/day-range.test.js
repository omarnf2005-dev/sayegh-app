'use strict';
// FX.3 (docs/migration-plan.md «14. FX ثم P8a», item ج): the daily report's day is the Baghdad day (Asia/Baghdad, UTC+3, no summer
// time), not the day of the server's time zone, as the snapshot, the numbering and the register already are. What it proves:
//  1. dayRange: a date is that Baghdad day ([21:00 UTC the day before, the same an hour later the next day)), with its date as text; no
//     date is the Baghdad day of now (01:00 Baghdad is already tomorrow at 22:00 UTC); an invalid date is [NaN, NaN, ''];
//  2. /reports/daily and /api/v1/reports/daily count a sale at 00:00 and at 23:59:59.999 Baghdad in that day and not one a millisecond
//     earlier or at 00:00 the next day, and give the date asked for;
//  3. the same answers whatever the server's time zone (the run itself under TZ=Europe/Berlin and TZ=America/New_York).
// SQLite in memory over HTTP; run with test:pg (separate from the 412).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');
const { dayRange } = require('../lib/api/http.ts');

const H = 3600e3, D = 864e5, B = Date.UTC(2026, 10, 10) - 3 * H; // 2026-11-10 00:00 Baghdad
let db, srv, base, tok, key, store, n = 0;
const call = async (m, p, body, t = tok, h = {}) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}), ...h }, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, ...(await r.json()) }; };
const sale = (t, total) => db.prepare("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received) VALUES(?,?,?,'sale',?,'المالك','[]',?,'cash',1)").run('i' + (++n), store, 'S-' + n, t, total);

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db, { googleClientId: '' })); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`;
  const pw = 'owner-pass-1', reg = await call('POST', '/auth/register', { store_name: 'متجر اليوم', name: 'المالك', password: pw, password_confirm: pw, accept_legal: true }, '');
  store = reg.store_id; tok = (await call('POST', '/auth/login', { store_id: store, name: 'المالك', password: pw }, '')).token;
  key = (await call('POST', '/apikeys', { name: 'day', scopes: 'read' })).key;
});
after(async () => { await new Promise((r) => srv.close(r)); });

test('FX.3 dayRange: a date is that Baghdad day, no date is the Baghdad day of now, an invalid date is refused', () => {
  assert.deepEqual(dayRange('2026-11-10'), [B, B + D, '2026-11-10']);
  const realNow = Date.now;
  try {
    Date.now = () => B + D - H - 1; // 2026-11-10 22:59:59.999 Baghdad
    assert.deepEqual(dayRange(), [B, B + D, '2026-11-10']);
    Date.now = () => B + D + H; // 2026-11-11 01:00 Baghdad = 22:00 UTC on the 10th
    assert.deepEqual(dayRange(), [B + D, B + 2 * D, '2026-11-11'], 'already tomorrow in Baghdad');
    Date.now = () => B; assert.equal(dayRange()[2], '2026-11-10', 'midnight Baghdad is that day');
    Date.now = () => B - 1; assert.equal(dayRange()[2], '2026-11-09', 'a millisecond before is the day before');
  } finally { Date.now = realNow; }
  for (const bad of ['garbage', '2026-13-45', '1700000000000']) assert.deepEqual(dayRange(bad), [NaN, NaN, ''], bad);
});

test('FX.3 /reports/daily and /api/v1/reports/daily: the sales of that Baghdad day, from midnight to midnight', async () => {
  sale(B - 1, 1000); sale(B, 20000); sale(B + 12 * H, 300000); sale(B + D - 1, 4000000); sale(B + D, 50000000);
  const r = await call('GET', '/reports/daily?date=2026-11-10');
  assert.equal(r.s, 200); assert.equal(r.date, '2026-11-10'); assert.equal(r.invoices, 3); assert.equal(r.total, 20000 + 300000 + 4000000);
  const v = await call('GET', '/api/v1/reports/daily?date=2026-11-10', null, '', { 'x-api-key': key });
  assert.equal(v.s, 200, JSON.stringify(v)); assert.equal(v.date, '2026-11-10'); assert.equal(v.invoices, 3); assert.equal(v.total, 20000 + 300000 + 4000000);
  const next = await call('GET', '/reports/daily?date=2026-11-11'); assert.equal(next.date, '2026-11-11'); assert.equal(next.invoices, 1); assert.equal(next.total, 50000000);
});

test('FX.3 the same day whatever the time zone of the server', () => {
  for (const tz of ['Europe/Berlin', 'America/New_York', 'Asia/Baghdad']) {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', "const {dayRange}=require('./lib/api/http.ts');process.stdout.write(JSON.stringify([dayRange('2026-11-10'),dayRange('2026-03-29')]))"], { cwd: path.join(__dirname, '..'), env: { ...process.env, TZ: tz }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), [[B, B + D, '2026-11-10'], [Date.UTC(2026, 2, 29) - 3 * H, Date.UTC(2026, 2, 30) - 3 * H, '2026-03-29']], tz + ' (with the European change of hour on 2026-03-29)');
  }
});
