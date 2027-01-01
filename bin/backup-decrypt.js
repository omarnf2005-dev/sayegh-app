#!/usr/bin/env node
'use strict';
// L3: يفك نسخة مشفّرة نُزّلت من المخزن خارج الخادم (.enc) إلى ملف عادي، للاستعادة.
// الاستعمال: BACKUP_ENC_KEY=<المفتاح> npm run backup:decrypt -- <الملف.enc> <الخرج>
// المفتاح من متغير البيئة وحده، لا وسيطاً، فلا يبقى في سجل الأوامر.
const fs = require('node:fs');
const { encKey, decryptFile, DecryptError } = require('../lib/domain/offsite.ts');

(async () => {
  const [src, dst] = process.argv.slice(2);
  if (!src || !dst) { console.error('usage: BACKUP_ENC_KEY=<key> npm run backup:decrypt -- <file.enc> <output>'); process.exit(2); }
  const key = encKey(process.env);
  if (!key) { console.error('BACKUP_ENC_KEY is missing or not 32 bytes (64 hex characters or base64)'); process.exit(2); }
  if (fs.existsSync(dst)) { console.error('the output file exists already: ' + dst); process.exit(2); }
  try { await decryptFile(src, dst, key); } catch (e) { console.error(e instanceof DecryptError ? e.message : String(e && e.message)); process.exit(1); }
  console.log(dst + ' ' + fs.statSync(dst).size + ' bytes');
})();
