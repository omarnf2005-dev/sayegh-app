'use strict';
// L.1 (docs/migration-plan.md «17. L»): عدّاد أسطر النص العربي في web/src خارج web/src/i18n/، بلا التعليقات: السطر الذي يبدأ بـ //،
// وما بعد // المسبوقة بفراغ (لا يمسّ https://)، وتعليقات /* */. يستعمله test-pg/i18n.test.js، و`node test-pg/lib/i18n-count.cjs --write`
// يكتب الأعداد الحالية في test-pg/fixtures/i18n-ratchet.json بعد استخراج نصوص ملف.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const SRC = path.join(ROOT, 'web', 'src');
const FIXTURE = path.join(ROOT, 'test-pg', 'fixtures', 'i18n-ratchet.json');
const ARABIC = /[\u0600-\u06FF]/;

function files(dir = SRC, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (p !== path.join(SRC, 'i18n')) files(p, out); } else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out.sort();
}
function arabicLines(text) {
  const noBlock = text.replace(/\/\*[\s\S]*?\*\//g, '');
  return noBlock.split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '')).filter((l) => ARABIC.test(l)).length;
}
function counts() {
  const out = {};
  for (const p of files()) { const n = arabicLines(fs.readFileSync(p, 'utf8')); if (n) out[path.relative(ROOT, p).split(path.sep).join('/')] = n; }
  return out;
}
module.exports = { counts, arabicLines, files, FIXTURE, ROOT, SRC };
if (require.main === module && process.argv.includes('--write')) {
  fs.writeFileSync(FIXTURE, JSON.stringify(counts(), null, 1) + '\n');
  console.log('written', FIXTURE);
}
