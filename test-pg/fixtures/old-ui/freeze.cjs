'use strict';
// M4.1.0 (docs/migration-plan.md «M4.1: PR plan»، القراران 3 و5): نسخة مجمّدة من الواجهة القديمة لاختبارات test-pg وحدها، قبل أن تُحذف
// من public/ في M4.1.2. لا يخدمها الخادم أبداً. يُشغَّل مرة واحدة من جذر المستودع: node test-pg/fixtures/old-ui/freeze.cjs
// فينسخ الملفات كما هي، ويكتب SOURCE.json بمعرّف commit الذي نُسخت منه وبصمة SHA-256 لكل ملف. وtest-pg/old-ui-freeze.test.js يتحقق
// منها. وبعد الحذف لا يُشغَّل ثانية (لا مصدر له).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..', '..', '..'), OUT = __dirname;
const FILES = ['shell.html', 'core.js', 'mods1.js', 'mods2.js', 'mods3.js', 'mods4.js', 'boot.js', 'admin.html'];
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain', '--', ...FILES.map((f) => 'public/' + f)], { cwd: ROOT, encoding: 'utf8' }).trim();
if (dirty) throw new Error('public/ has uncommitted changes to the old interface: commit or discard them first\n' + dirty);
const files = {};
for (const f of FILES) {
  const b = fs.readFileSync(path.join(ROOT, 'public', f));
  fs.writeFileSync(path.join(OUT, f), b);
  files[f] = crypto.createHash('sha256').update(b).digest('hex');
}
fs.writeFileSync(path.join(OUT, 'SOURCE.json'), JSON.stringify({ commit, from: 'public/', files }, null, 2) + '\n');
console.log('froze', FILES.length, 'files from', commit);
