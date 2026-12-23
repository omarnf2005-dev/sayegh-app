#!/usr/bin/env node
'use strict';
// إنشاء مدير منصة (دور owner) من الطرفية. كلمة المرور تُطلب تفاعلياً بلا صدى،
// ولا تُكتب في ملف ولا تُطبع ولا تُمرَّر كوسيط أو متغير بيئة.
// الاستعمال: npm run admin:create -- <اسم المدير>
// مسار قاعدة البيانات: DB_FILE كما في server.js (الافتراضي ./dhahab.db).
const path = require('node:path');
const { open } = require('../db');
const { createAdmin, AdminError } = require('../lib/domain/admin.ts');

// يقرأ سطراً من stdin بلا صدى؛ يتطلب طرفية تفاعلية (TTY).
function promptHidden(label, stdin = process.stdin, out = process.stderr) {
  return new Promise((resolve, reject) => {
    if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') return reject(new Error('stdin ليست طرفية تفاعلية (TTY): لا يمكن إدخال كلمة المرور بأمان.'));
    out.write(label);
    let buf = '';
    const done = (fn, v) => { stdin.removeListener('data', onData); stdin.setRawMode(false); stdin.pause(); out.write('\n'); fn(v); };
    const onData = (chunk) => {
      for (const ch of String(chunk)) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return done(resolve, buf);
        if (ch === '\u0003') return done(reject, new Error('أُلغي الإدخال.'));
        if (ch === '\u007f' || ch === '\b') buf = Array.from(buf).slice(0, -1).join('');
        else if (ch >= ' ') buf += ch;
      }
    };
    stdin.setEncoding('utf8'); stdin.setRawMode(true); stdin.resume(); stdin.on('data', onData);
  });
}

// prompt قابلة للحقن للاختبار؛ الافتراضي هو الإدخال المخفي.
async function run({ name, dbFile, prompt = promptHidden, out = console.log } = {}) {
  if (!name || !String(name).trim()) throw new Error('الاستعمال: npm run admin:create -- <اسم المدير>');
  const pw = await prompt('كلمة المرور: ');
  const pw2 = await prompt('أعد كتابة كلمة المرور: ');
  if (pw !== pw2) throw new Error('كلمتا المرور غير متطابقتين.');
  const db = await open(dbFile);
  const a = await createAdmin(db, { name, password: pw, role: 'owner' }); // db.js لا يوفّر close؛ يُغلق المقبض بانتهاء العملية
  // سر TOTP يُطبع مرة واحدة فقط إلى الطرفية بعد نجاح الإنشاء؛ لا يُكتب في ملف ولا يُسجَّل.
  out(a.name); out('تم إنشاء المدير بنجاح.');
  out('احفظ هذا السر الآن في تطبيق المصادقة. لن يُعرض مرة أخرى.'); out(a.totp_secret);
  out('بعد إضافته نفّذ الأمر Clear-Host لمسح الشاشة.');
  return a.name;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  run({ name: args[0], dbFile: path.resolve(process.env.DB_FILE || './dhahab.db') }).catch((e) => {
    console.error(e instanceof AdminError ? `${e.code}: ${e.message}` : e.message);
    process.exit(1);
  });
}
module.exports = { run, promptHidden };
