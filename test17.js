'use strict';
// M1.2.11e characterization (قبل جعل open() غير متزامنة): (أ) كتلة التشغيل الرئيسية في server.js تُقلع بمقبض قاعدة يعمل،
// (ب) open() تفشل عند فشل التهيئة (bootstrap). كلاهما يمرّ اليوم (رمي متزامن) ويجب أن يبقى بعد التحويل (رفض Promise).
// قاعدة وأسرار وملفات نسخ في مجلد مؤقت فقط؛ لا شيء من dhahab.db ولا .dhahab-secret الحقيقيين.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { open, SCHEMA } = require('./db');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

test('server main: `node server.js` يُقلع بقاعدة مؤقتة ويقرأ منها عبر HTTP بلا أخطاء «is not a function»', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-boot-')), port = await freePort();
  const env = { ...process.env, DB_FILE: path.join(dir, 'boot.db'), BACKUP_DIR: path.join(dir, 'backups'), ARCHIVE_DIR: path.join(dir, 'archives'), PORT: String(port) };
  delete env.JWT_SECRET; delete env.DATA_KEY; delete env.BACKUP_MIRROR_DIR; // السر يُولَّد بجوار القاعدة المؤقتة
  let out = '', exited = null;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, 'server.js')], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('exit', (code, sig) => { exited = { code, sig }; });
  try {
    let res = null; const deadline = Date.now() + 20000;
    while (!res) {
      assert.equal(exited, null, 'الخادم خرج قبل الجاهزية: ' + JSON.stringify(exited) + '\n' + out);
      assert.ok(Date.now() < deadline, 'انتهت مهلة انتظار الخادم (20 ثانية)\n' + out);
      try { res = await fetch(`http://127.0.0.1:${port}/legal/current?kind=refund`); } catch { await sleep(100); }
    }
    assert.equal(res.status, 200, out);
    assert.equal((await res.json()).kind, 'refund'); // قراءة فعلية من القاعدة (نص الاسترداد المبذور)
    await sleep(500); // أخطاء النسخ الاحتياطي والـ tick تُطبع بعد الإقلاع مباشرة
    assert.ok(!/is not a function/.test(out), 'مخرجات الخادم:\n' + out);
    assert.ok(fs.existsSync(path.join(dir, 'boot.db')) && fs.existsSync(path.join(dir, '.dhahab-secret')), 'القاعدة والسر في المجلد المؤقت');
  } finally {
    child.kill('SIGKILL'); if (exited === null) await new Promise((r) => child.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('open(): تفشل حين تفشل التهيئة: (1) bootstrap بلا باقة «الشريك» برمز NO_PLAN، (2) بذر نص الاسترداد', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-open-')), file = path.join(dir, 'broken.db');
  try {
    const raw = new DatabaseSync(file);
    raw.exec(SCHEMA);
    raw.prepare("INSERT INTO plans(id,code,name,created_at) VALUES('p1','basic','الأساسية',1)").run(); // باقات موجودة فلا تُبذر، وبلا «partner»
    raw.prepare("INSERT INTO stores(id,name,created_at) VALUES('s-old','قديم',1)").run(); // متجر قائم بلا اشتراك
    raw.close();
    await assert.rejects(async () => open(file), (e) => e.code === 'NO_PLAN' && e.status === 500);
    const chk = new DatabaseSync(file);
    try { assert.equal(chk.prepare('SELECT COUNT(*) n FROM subscriptions').get().n, 0, 'لا اشتراك نصف مكتوب'); } finally { chk.close(); }

    // (2) bootstrap ينجح، ويفشل بذر نص الاسترداد (legal.seed): ملف فيه مشغّل يمنع الإدراج في legal_documents.
    const file2 = path.join(dir, 'seed-blocked.db'), raw2 = new DatabaseSync(file2);
    raw2.exec(SCHEMA);
    raw2.exec("CREATE TRIGGER block_legal BEFORE INSERT ON legal_documents BEGIN SELECT RAISE(ABORT, 'legal-seed-blocked'); END");
    raw2.close();
    await assert.rejects(async () => open(file2), /legal-seed-blocked/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
