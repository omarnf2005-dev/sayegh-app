'use strict';
// L3 (المراجعة الهندسية 2027-01-01؛ قرار المالك «1أ»: Cloudflare R2): النسخة المشفّرة خارج الخادم. يثبت:
//  1. SigV4 كما في مجموعة اختبارات AWS المنشورة (aws-sig-v4-test-suite: get-vanilla وget-vanilla-query-order-key-case وpost-header-key-sort)؛
//  2. التشفير AES-256-GCM: الملف المشفّر لا يحوي النص، ويُفك كما كان بايتاً ببايت، والمفتاح الخاطئ أو بايت معدّل يُرفض بلا ملف خرج؛ وnpm run backup:decrypt؛
//  3. الإعداد: لا شيء مضبوطاً معطّل بلا سطر، وبعضه مشكلة بأسماء المتغيرات وحدها ولا رفع، وhttp مرفوض في الإنتاج، والمفتاح 32 بايتاً؛
//  4. دورة الرفع على مخزن S3 وهمي: النسخ اليومية والمرفقات والأرشيف مشفّرة، وكل طلب موقّع يتحقق منه المخزن، ولا يُرفع الملف ثانيةً إلا إن تغيّر،
//     والاحتفاظ (آخر 30 يومية وأول نسخة من كل شهر لـ 12 شهراً، والمرفقات لا تُحذف)، وحجم المخزن في السجل، وفشل المخزن لا يرمي ولا يُسجَّل مرفوعاً.
// منفصل عن npm test (الـ 412 كما هي).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const O = require('../lib/domain/offsite.ts');

// ---------- 1) SigV4: aws-sig-v4-test-suite ----------
const SUITE = { keyId: 'AKIDEXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'service', amzDate: '20150830T123600Z' };
const EMPTY = crypto.createHash('sha256').update('').digest('hex');
const scope = 'AKIDEXAMPLE/20150830/us-east-1/service/aws4_request';
test('L3 SigV4: get-vanilla, get-vanilla-query-order-key-case and post-header-key-sort from the AWS test suite', () => {
  assert.equal(O.authorization({ ...SUITE, method: 'GET', path: '/', headers: { Host: 'example.amazonaws.com', 'X-Amz-Date': '20150830T123600Z' }, payloadHash: EMPTY }),
    `AWS4-HMAC-SHA256 Credential=${scope}, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31`);
  assert.equal(O.authorization({ ...SUITE, method: 'GET', path: '/', query: { Param2: 'value2', Param1: 'value1' }, headers: { Host: 'example.amazonaws.com', 'X-Amz-Date': '20150830T123600Z' }, payloadHash: EMPTY }),
    `AWS4-HMAC-SHA256 Credential=${scope}, SignedHeaders=host;x-amz-date, Signature=b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500`);
  assert.equal(O.authorization({ ...SUITE, method: 'POST', path: '/', headers: { Host: 'example.amazonaws.com', 'My-Header1': 'value1', 'X-Amz-Date': '20150830T123600Z' }, payloadHash: EMPTY }),
    `AWS4-HMAC-SHA256 Credential=${scope}, SignedHeaders=host;my-header1;x-amz-date, Signature=c5410059b04c1ee005303aed430f6e6645f61f4dc9e1461ec8f8916fdf18852c`);
  assert.equal(O.uriEncode('a b/ق~'), 'a%20b%2F%D9%82~'); assert.equal(O.uriEncode('a b/ق~', true), 'a%20b/%D9%82~');
});

// ---------- 2) التشفير ----------
let dir;
before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-off-')); });
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const KEY = crypto.randomBytes(32), KEYHEX = KEY.toString('hex');

test('L3 encryption: no plaintext in the file, byte for byte back, a wrong key or one changed byte refused with no output', async () => {
  const src = path.join(dir, 'plain.db'), enc = path.join(dir, 'plain.enc'), out = path.join(dir, 'back.db');
  const body = Buffer.concat([Buffer.from('SQLite format 3\0 صور الهويات '), crypto.randomBytes(300000)]);
  fs.writeFileSync(src, body);
  await O.encryptFile(src, enc, KEY);
  const e = fs.readFileSync(enc);
  assert.equal(e.length, body.length + 4 + 12 + 16); assert.equal(e.subarray(0, 4).toString(), 'DHB1');
  assert.equal(e.indexOf(Buffer.from('SQLite format 3')), -1, 'no plaintext');
  await O.decryptFile(enc, out, KEY); assert.ok(fs.readFileSync(out).equals(body)); fs.rmSync(out);
  await assert.rejects(O.decryptFile(enc, out, crypto.randomBytes(32)), O.DecryptError); assert.equal(fs.existsSync(out), false, 'no output from a wrong key');
  const bad = Buffer.from(e); bad[5000] ^= 1; fs.writeFileSync(enc + '.bad', bad);
  await assert.rejects(O.decryptFile(enc + '.bad', out, KEY), O.DecryptError); assert.equal(fs.existsSync(out), false);
  await assert.rejects(O.decryptFile(src, out, KEY), O.DecryptError, 'not an encrypted file');
  // npm run backup:decrypt: the key from the environment, never an argument
  const cli = path.join(__dirname, '..', 'bin', 'backup-decrypt.js'), o2 = path.join(dir, 'cli.db');
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, enc, o2], { env: { ...process.env, BACKUP_ENC_KEY: KEY.toString('base64') } });
  assert.ok(fs.readFileSync(o2).equals(body));
  assert.throws(() => execFileSync(process.execPath, [cli, enc, path.join(dir, 'x.db')], { env: { ...process.env, BACKUP_ENC_KEY: '' }, stdio: 'pipe' }), /BACKUP_ENC_KEY/);
  assert.throws(() => execFileSync(process.execPath, [cli, enc, o2], { env: { ...process.env, BACKUP_ENC_KEY: KEYHEX }, stdio: 'pipe' }), /exists already/);
});

// ---------- 3) الإعداد ----------
const FULL = (ep) => ({ OFFSITE_ENDPOINT: ep, OFFSITE_BUCKET: 'dhahab-backups', OFFSITE_KEY_ID: 'key-id', OFFSITE_SECRET: 'secret-value', BACKUP_ENC_KEY: KEYHEX });
test('L3 settings: off when none is set; a part is a problem naming the variables only; http refused in production; the key must be 32 bytes', () => {
  assert.deepEqual(O.offsiteConfig({}), { off: true });
  assert.deepEqual(O.offsiteConfig({ OFFSITE_BUCKET: 'b' }), { problem: 'missing OFFSITE_ENDPOINT, OFFSITE_KEY_ID, OFFSITE_SECRET, BACKUP_ENC_KEY' });
  assert.equal(O.offsiteConfig({ ...FULL('http://127.0.0.1:9'), NODE_ENV: 'production' }).problem, 'OFFSITE_ENDPOINT must be https');
  assert.equal(O.offsiteConfig({ ...FULL('https://x.r2.cloudflarestorage.com'), BACKUP_ENC_KEY: 'short' }).problem, 'BACKUP_ENC_KEY must be 32 bytes, as 64 hex characters or base64');
  const c = O.offsiteConfig({ ...FULL('https://x.r2.cloudflarestorage.com'), BACKUP_ENC_KEY: KEY.toString('base64') });
  assert.equal(c.region, 'auto'); assert.equal(c.keepDaily, 30); assert.equal(c.keepMonths, 12); assert.ok(c.key.equals(KEY));
  const d = O.offsiteConfig({ ...FULL('https://x'), OFFSITE_KEEP_DAILY: '7', OFFSITE_KEEP_MONTHS: '0' }); assert.equal(d.keepDaily, 7); assert.equal(d.keepMonths, 0);
});

test('L3 retention: the last 30 daily backups and the first of each month for 12 months; uploads and archives never', () => {
  const now = Date.parse('2027-06-15T12:00:00Z'), objs = [];
  for (let t = Date.parse('2026-01-01T00:00:00Z'); t <= now; t += 86400e3) objs.push('backups/dhahab-pg-' + new Date(t).toISOString().slice(0, 10) + '.dump');
  objs.push('uploads/proofs/a.jpg', 'archives/2026-01.json.gz');
  const del = new Set(O.toPrune(objs, { keepDaily: 30, keepMonths: 12 }, now)), kept = objs.filter((o) => !del.has(o));
  assert.ok(!del.has('uploads/proofs/a.jpg') && !del.has('archives/2026-01.json.gz'), 'never an upload or an archive');
  const keptDays = kept.filter((o) => o.startsWith('backups/')).map((o) => o.slice(-15, -5)).sort();
  const last30 = objs.filter((o) => o.startsWith('backups/')).map((o) => o.slice(-15, -5)).sort().slice(-30);
  const firsts = ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01', '2027-04-01', '2027-05-01', '2027-06-01'];
  assert.deepEqual(keptDays, [...new Set([...firsts, ...last30])].sort());
  assert.ok(del.has('backups/dhahab-pg-2026-06-01.dump'), 'the thirteenth month goes');
});

// ---------- 4) الدورة على مخزن S3 وهمي ----------
function fakeS3(secret, { fail = null } = {}) {
  const objects = new Map(), reqs = [];
  const srv = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
      const u = new URL(req.url, 'http://x'), q = Object.fromEntries(u.searchParams);
      const hs = Object.fromEntries(['host', 'x-amz-date', 'x-amz-content-sha256', ...(req.headers['content-length'] && req.method === 'PUT' ? ['content-length'] : [])].map((k) => [k, req.headers[k]]));
      const want = O.authorization({ method: req.method, path: u.pathname, query: q, headers: hs, payloadHash: req.headers['x-amz-content-sha256'], keyId: 'key-id', secret, region: 'auto', service: 's3', amzDate: req.headers['x-amz-date'] });
      reqs.push({ m: req.method, p: u.pathname, q });
      if (req.headers.authorization !== want) { res.writeHead(403); return res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>'); }
      if (fail && fail(req)) { res.writeHead(500); return res.end('<Error><Code>InternalError</Code></Error>'); }
      const key = decodeURIComponent(u.pathname.replace(/^\/dhahab-backups\/?/, ''));
      if (req.method === 'PUT') { objects.set(key, Buffer.concat(chunks)); res.writeHead(200); return res.end(); }
      if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
      if (req.method === 'GET' && q['list-type'] === '2') {
        const all = [...objects.entries()].sort(), start = Number(q['continuation-token'] || 0), page = all.slice(start, start + 2), more = start + 2 < all.length;
        res.writeHead(200, { 'content-type': 'application/xml' });
        return res.end(`<ListBucketResult><IsTruncated>${more}</IsTruncated>${page.map(([k, v]) => `<Contents><Key>${k}</Key><Size>${v.length}</Size></Contents>`).join('')}${more ? `<NextContinuationToken>${start + 2}</NextContinuationToken>` : ''}</ListBucketResult>`);
      }
      res.writeHead(400); res.end();
    });
  });
  return { srv, objects, reqs };
}
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r('http://127.0.0.1:' + srv.address().port)));

test('L3 tick: dailies, uploads and archives go up encrypted and signed, once each; retention; the bucket size logged; a failure is not recorded', async () => {
  const bdir = path.join(dir, 'b'), udir = path.join(dir, 'u'), adir = path.join(dir, 'a');
  for (const d of [bdir, path.join(udir, 'proofs'), adir]) fs.mkdirSync(d, { recursive: true });
  const now = Date.parse('2027-03-10T06:00:00Z');
  for (let i = 0; i < 35; i++) fs.writeFileSync(path.join(bdir, 'dhahab-pg-' + new Date(now - i * 86400e3).toISOString().slice(0, 10) + '.dump'), 'dump ' + i);
  fs.writeFileSync(path.join(bdir, 'dhahab-pre-restore-20270301T000000000Z.db'), 'not daily'); fs.writeFileSync(path.join(bdir, 'notes.txt'), 'x');
  fs.writeFileSync(path.join(udir, 'proofs', 'p1.jpg'), 'proof image'); fs.writeFileSync(path.join(udir, '.hidden'), 'x');
  fs.writeFileSync(path.join(adir, '2027-01.json.gz'), 'archive');
  const S = fakeS3('secret-value'), base = await listen(S.srv), env = { ...FULL(base), NODE_ENV: 'test' };
  const logs = [], log = (...a) => logs.push(a.join(' ')), out = [], ol = console.log; console.log = (...a) => out.push(a.join(' '));
  try {
    const r = await O.offsiteTick({ backupDir: bdir, uploadDir: udir, archiveDir: adir }, { env, now, log });
    assert.deepEqual(r.failed, []); assert.equal(logs.length, 0, logs.join('\n'));
    assert.equal(r.uploaded.length, 35 + 2); assert.ok(r.uploaded.includes('uploads/proofs/p1.jpg') && r.uploaded.includes('archives/2027-01.json.gz'));
    assert.ok(!r.uploaded.some((o) => /pre-restore|notes|hidden/.test(o)), 'daily backups only, no hidden files');
    // 35 dailies from 2027-02-04 to 2027-03-10: the newest 30, and 2027-03-01 is among them; February's first is 2027-02-04 (kept)
    assert.deepEqual(r.deleted.sort(), ['backups/dhahab-pg-2027-02-05.dump', 'backups/dhahab-pg-2027-02-06.dump', 'backups/dhahab-pg-2027-02-07.dump', 'backups/dhahab-pg-2027-02-08.dump']);
    for (const [k, v] of S.objects) { assert.ok(k.endsWith('.enc'), k); assert.equal(v.subarray(0, 4).toString(), 'DHB1'); assert.equal(v.indexOf(Buffer.from('proof image')), -1); }
    const p1 = path.join(dir, 'p1.enc'), p1o = path.join(dir, 'p1.out'); fs.writeFileSync(p1, S.objects.get('uploads/proofs/p1.jpg.enc'));
    await O.decryptFile(p1, p1o, KEY); assert.equal(fs.readFileSync(p1o, 'utf8'), 'proof image', 'the uploaded copy decrypts');
    const total = [...S.objects.values()].reduce((a, v) => a + v.length, 0);
    assert.equal(r.bucketBytes, total, 'the size over several pages of the list');
    assert.ok(out.some((l) => l.startsWith('[offsite]') && l.includes('"bucket_bytes":' + total)), out.join('\n'));
    assert.equal(fs.readdirSync(bdir).filter((f) => f.startsWith('.offsite-')).length, 0, 'no temporary folder left');
    // again: nothing new goes up; a changed upload goes up again
    const n0 = S.reqs.length, r2 = await O.offsiteTick({ backupDir: bdir, uploadDir: udir, archiveDir: adir }, { env, now, log });
    assert.deepEqual([r2.uploaded, r2.deleted], [[], []]); assert.equal(S.reqs.length, n0, 'not one request');
    fs.writeFileSync(path.join(udir, 'proofs', 'p1.jpg'), 'proof image, bigger');
    assert.deepEqual((await O.offsiteTick({ backupDir: bdir, uploadDir: udir, archiveDir: adir }, { env, now, log })).uploaded, ['uploads/proofs/p1.jpg']);
    // a failing store: refused, logged, not recorded, and tried again next time
    fs.writeFileSync(path.join(udir, 'proofs', 'p2.jpg'), 'second');
    const F = fakeS3('secret-value', { fail: (q) => q.method === 'PUT' }), fb = await listen(F.srv);
    const r3 = await O.offsiteTick({ backupDir: bdir, uploadDir: udir }, { env: { ...env, OFFSITE_ENDPOINT: fb }, now, log });
    assert.deepEqual(r3.failed, ['uploads/proofs/p2.jpg']); assert.ok(logs.some((l) => l.includes('500')));
    F.srv.close();
    assert.deepEqual((await O.offsiteTick({ backupDir: bdir, uploadDir: udir }, { env, now, log })).uploaded, ['uploads/proofs/p2.jpg'], 'tried again');
    // a wrong secret: the store refuses the signature; nothing recorded
    fs.writeFileSync(path.join(udir, 'proofs', 'p3.jpg'), 'third');
    const r4 = await O.offsiteTick({ backupDir: bdir, uploadDir: udir }, { env: { ...env, OFFSITE_SECRET: 'wrong' }, now, log });
    assert.deepEqual(r4.failed, ['uploads/proofs/p3.jpg']); assert.ok(logs.some((l) => l.includes('403')));
    // a part of the settings: one line naming the variables, nothing uploaded
    const r5 = await O.offsiteTick({ backupDir: bdir }, { env: { OFFSITE_BUCKET: 'b' }, now, log });
    assert.equal(r5.problem, 'missing OFFSITE_ENDPOINT, OFFSITE_KEY_ID, OFFSITE_SECRET, BACKUP_ENC_KEY');
    assert.ok(logs.at(-1).includes('missing OFFSITE_ENDPOINT') && !logs.at(-1).includes('secret-value'));
    assert.deepEqual(await O.offsiteTick({ backupDir: bdir }, { env: {}, now, log }), { uploaded: [], deleted: [], failed: [], off: true });
  } finally { console.log = ol; S.srv.close(); }
});
