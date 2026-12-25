'use strict';
// M4.1.0: الواجهة القديمة من نسختها المجمّدة في test-pg/fixtures/old-ui/ (لا من public/)، فتبقى اختبارات المقارنة بها بعد حذفها في M4.1.2.
// oldIndex() تجمع الصفحة كما كانت assembleIndex() في lib/api/router.ts تجمعها: القالب ثم الأجزاء الستة بالترتيب نفسه في سكربت واحد.
const fs = require('node:fs'), path = require('node:path');
const DIR = path.join(__dirname, '..', 'fixtures', 'old-ui');
const PARTS = ['core.js', 'mods1.js', 'mods2.js', 'mods3.js', 'mods4.js', 'boot.js'];
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const oldIndex = () => read('shell.html').replace('<!--SCRIPTS-->', () => '<script>\n' + PARTS.map(read).join('\n') + '\n</script>');
module.exports = { DIR, PARTS, read, oldIndex, oldAdmin: () => read('admin.html') };
