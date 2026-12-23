// الأرشفة الشهرية لكل متجر.
// M1.4.8 (docs/migration-plan.md, M1.4): نُقلت من routes.js بلا تغيير منطق ولا حذف سطر. يعيد routes.js تصدير الدوال الثلاث (ويبقى
// CommonJS حتى M1.6)، فيبقى test2.js وserver.js بلا تعديل. الأنواع تصف ولا تغيّر: معاملات الدوال من النوع any.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { clientOf } from '../db/client-of.ts';
import { withStoreTx } from '../db/store-lock.ts';
import { withStore } from '../db/store-context.ts';
import { cross } from '../db/cross-store.ts';

const sha = (s: any) => crypto.createHash('sha256').update(s).digest('hex'); // نسخة من sha في routes.js، الذي يبقى يستعملها لمفاتيح API

// ===== الأرشفة الشهرية: ملف JSON لكل شهر مغلق مع بصمة SHA-256 للكشف عن أي تعديل =====
// «أخّر الأرشفة» (موافقة المالك الصريحة 2026-12-22؛ المدة اختيار المدير الفني بتفويض المالك، M1.2b-3b PR 9): لا يُؤرشف شهر حتى تمضي
// ARCHIVE_DELAY_DAYS بعد نهايته (UTC)، فبيع غير متصل بوقت داخل الشهر يصل في المهلة يدخل أرشيفه. والقراءات الثلاث معاملة مقفلة واحدة
// لكل متجر وشهر (ح2-4)، فالأرشيف لقطة متسقة؛ والملف يُكتب بعد المعاملة، ولا معاملة حول الحلقة (L4).
const ARCHIVE_DELAY_DAYS = 7;
// إصلاح بعد PR 4.4: only = متجر واحد (طلب «أرشف الآن» من مالك متجر يؤرشف متجره وحده: في سياقه يُرفض أي متجر آخر، وأرشفة المتاجر
// الأخرى ليست شأنه)؛ بلا only كل المتاجر، للمهمة الخلفية في server.js خارج أي سياق
async function archiveMonths(db: any, dir: any, now: any = Date.now(), only?: any) {
  const c = clientOf(db), made: any[] = [];
  for (const { id } of only ? [{ id: only }] : await cross(c, 'all', 'dhahab_stores_all', [], 'SELECT id FROM stores ORDER BY created_at, id', [])) { // 4.8: عابرة
    const months = new Set((await withStore(id, () => c.all('SELECT t FROM invoices WHERE store_id=?', [id]))).map((r: any) => new Date(r.t).toISOString().slice(0, 7))); // 4.5: في سياق المتجر
    for (const m of months) {
      const from = Date.parse(m + '-01T00:00:00Z'), to = Date.UTC(+m.slice(0, 4), +m.slice(5), 1);
      if (now < to + ARCHIVE_DELAY_DAYS * 864e5) continue; // الشهر الجاري، والمنتهي قبل أقل من المهلة
      const f = path.join(dir, id, m + '.json'); if (fs.existsSync(f)) continue;
      const body = await withStoreTx(db, id, null, async (t: any) => JSON.stringify({ store: id, month: m, invoices: await t.all('SELECT * FROM invoices WHERE store_id=? AND t>=? AND t<? ORDER BY t, no', [id, from, to]),
        audit: await t.all('SELECT * FROM audit WHERE store_id=? AND t>=? AND t<? ORDER BY seq', [id, from, to]), prices: await t.all('SELECT * FROM price_history WHERE store_id=? AND t>=? AND t<? ORDER BY t, id', [id, from, to]) }));
      if (fs.existsSync(f)) continue; // فحص ثانٍ بلا await قبل الكتابة: تشغيلان متزامنان (المؤقّت و/archive/run) لا يكتبان الملف نفسه مرتين، كما كان حين كانت الدالة متزامنة
      fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); fs.writeFileSync(f + '.sha256', sha(body)); made.push(f);
    }
  }
  return made;
}
function listArchives(dir: any, store: any) {
  const d = path.join(dir, store); if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((x) => /^\d{4}-\d{2}\.json$/.test(x)).sort().map((x) => { const b = fs.readFileSync(path.join(d, x), 'utf8'), h = fs.readFileSync(path.join(d, x + '.sha256'), 'utf8').trim(); return { month: x.slice(0, 7), bytes: b.length, intact: sha(b) === h, sha: h }; });
}
function readArchive(dir: any, store: any, m: any) {
  if (!/^\d{4}-\d{2}$/.test(m)) return null; const f = path.join(dir, store, m + '.json'); if (!fs.existsSync(f)) return null;
  const b = fs.readFileSync(f, 'utf8'); return { intact: sha(b) === fs.readFileSync(f + '.sha256', 'utf8').trim(), data: JSON.parse(b) };
}

export { archiveMonths, listArchives, readArchive };
