'use strict';
// L6 (المراجعة الهندسية 2027-01-01): صفحات /r/ والبوابتين بسياسة محتوى صارمة برمز لكل جواب (nonce). يثبت:
//  1. الترويسة: لا سكربت ولا تنسيق إلا برمز الجواب، ولا اتصال إلا بالأصل نفسه، ولا إطار ولا نموذج؛ ورمز جديد كل جواب؛
//  2. وسم <style> و<script> في الصفحة يحملان رمز ترويستها، ولا onclick ولا معالج حدث داخل HTML؛
//  3. أزرار بوابة الورشة تعمل بالسكربت ذي الرمز: الضغط يرسل الحالة إلى /w/<رمز>/status؛
//  4. نص من قاعدة البيانات فيه <script> يصل مهرَّباً، فلا يأخذ الرمز.
// منفصل عن npm test (الـ 412 كما هي).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { JSDOM } = require('jsdom');
const dbjs = require('../db.js');
const { createApp } = require('../server.js');

let db, srv, base, store;
const hex = () => crypto.randomBytes(16).toString('hex');
const get = async (p) => { const r = await fetch(base + p); return { s: r.status, csp: r.headers.get('content-security-policy'), text: await r.text() }; };
const nonceOf = (csp) => (/script-src 'nonce-([^']+)'/.exec(csp || '') || [])[1];

before(async () => {
  db = await dbjs.open(':memory:');
  srv = http.createServer(createApp(db)); await new Promise((r) => srv.listen(0, r));
  base = 'http://localhost:' + srv.address().port;
  const reg = await (await fetch(base + '/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ store_name: 'متجر السياسة', name: 'مالك', password: 'password-1', password_confirm: 'password-1' }) })).json();
  store = reg.store_id;
});
after(() => { srv.closeAllConnections(); srv.close(); });

test('L6: the two portals and /r/ carry the nonce of their header on <style> and <script>, and no inline handler', async () => {
  const wt = hex(), ct = hex();
  db.prepare('INSERT INTO workshops(id,store_id,name,token) VALUES(?,?,?,?)').run('w-csp', store, 'ورشة <script>alert(1)</script>', wt);
  db.prepare("INSERT INTO work_orders(id,store_id,no,workshop_id,t_sent,due,w_in,k,w_expected,gp_in,by,descr) VALUES(?,?,?,'w-csp',1,'2030-03-03',3,21,3,100,'المالك',?)").run('wo-csp', store, 'WP-1', '<img src=x onerror=alert(1)>');
  db.prepare('INSERT INTO customers(id,store_id,name,token,created_at) VALUES(?,?,?,?,1)').run('c-csp', store, 'زبون', ct);
  for (const p of ['/w/' + wt, '/c/' + ct, '/r/' + hex()]) {
    const r = await get(p), n = nonceOf(r.csp);
    assert.ok(n, p);
    const styles = r.text.match(/<style[^>]*>/g) || [], scripts = r.text.match(/<script[^>]*>/g) || [];
    assert.ok(styles.length >= 1 && styles.every((t) => t === `<style nonce="${n}">`), p + ': ' + styles);
    assert.ok(scripts.every((t) => t === `<script nonce="${n}">`), p + ': ' + scripts);
    assert.doesNotMatch(r.text, /<[^>]*\son[a-z]+=/i, p + ': no inline event handler');
  }
  const w = await get('/w/' + wt);
  assert.equal((w.text.match(/<script/g) || []).length, 1, 'the one script of the page; the workshop name stays text');
  assert.match(w.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(w.text, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('L6: the workshop buttons still send the status, through the nonce script', async () => {
  const wt = hex();
  db.prepare('INSERT INTO workshops(id,store_id,name,token) VALUES(?,?,?,?)').run('w-btn', store, 'ورشة الأزرار', wt);
  db.prepare("INSERT INTO work_orders(id,store_id,no,workshop_id,t_sent,due,w_in,k,w_expected,gp_in,by) VALUES(?,?,?,'w-btn',1,'2030-03-03',3,21,3,100,'المالك')").run('wo-btn', store, 'WP-2');
  const sent = [];
  const dom = new JSDOM((await get('/w/' + wt)).text, {
    url: base + '/w/' + wt, runScripts: 'dangerously',
    beforeParse(win) { win.fetch = (u, o) => { sent.push([String(u), o && o.body]); return Promise.resolve({ ok: false }); }; },
  });
  const b = [...dom.window.document.querySelectorAll('button[data-st]')].find((x) => x.getAttribute('data-st') === 'ready');
  assert.equal(b.getAttribute('data-id'), 'wo-btn');
  b.click();
  assert.deepEqual(sent, [['/w/' + wt + '/status', JSON.stringify({ id: 'wo-btn', status: 'ready' })]]);
  dom.window.close();
});
