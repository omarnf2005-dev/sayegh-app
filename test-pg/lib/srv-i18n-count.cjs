'use strict';
// L.11 (docs/migration-plan.md «17. L»): عدّاد أسطر النص العربي في شيفرة الخادم خارج lib/i18n/، بلا التعليقات (كما i18n-count.cjs
// للواجهة): ملفات .js في الجذر إلا الاختبارات (test*.js) وgolden، وملفات lib/ ‎.ts و.js إلا lib/i18n/. يستعمله
// test-pg/srv-i18n.test.js، و`node test-pg/lib/srv-i18n-count.cjs --write` يكتب الأعداد الحالية في fixtures/srv-i18n-ratchet.json.
// فيه ما يبقى عربياً عن قصد (سجلات الخادم، ورسائل رفض الإقلاع، والقيم المخزّنة، وصفحات HTML العامة)، فهو حدّ لا يزيد لا هدف صفر.
const fs = require('node:fs');
const path = require('node:path');
const { arabicLines } = require('./i18n-count.cjs');

const ROOT = path.join(__dirname, '..', '..');
const FIXTURE = path.join(ROOT, 'test-pg', 'fixtures', 'srv-i18n-ratchet.json');

function files() {
  const out = fs.readdirSync(ROOT).filter((f) => f.endsWith('.js') && !/^test\d*\.js$/.test(f)).map((f) => path.join(ROOT, f));
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (p !== path.join(ROOT, 'lib', 'i18n')) walk(p); } else if (/\.(ts|js)$/.test(e.name)) out.push(p);
    }
  };
  walk(path.join(ROOT, 'lib'));
  return out.sort();
}
function counts() {
  const out = {};
  for (const p of files()) { const n = arabicLines(fs.readFileSync(p, 'utf8')); if (n) out[path.relative(ROOT, p).split(path.sep).join('/')] = n; }
  return out;
}
module.exports = { counts, files, FIXTURE, ROOT };
if (require.main === module && process.argv.includes('--write')) {
  fs.writeFileSync(FIXTURE, JSON.stringify(counts(), null, 1) + '\n');
  console.log('written', FIXTURE);
}
