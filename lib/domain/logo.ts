// L.1 (طلب المالك 2027-01-01، وقرارات المنسّق التقنية في plans/logo-plan.md): شعار المحل الاختياري. الصورة في store_logos صفاً لكل متجر
// (0027_store_logo.sql)، بعيداً عن stores لأن صفوفها تُقرأ في مسارات كثيرة، وstores.logo_ver نسختها لتعرف /invoice-info والأجهزة متى
// يُعاد جلبها. الجهاز يصغّر الصورة قبل الرفع (512 بكسل، WebP)، والخادم لا يثق بذلك: يتحقق من أن النص data: صارم بـ base64، وأن بايتات
// الملف تطابق النوع المعلن (PNG أو JPEG أو WebP، لا SVG ولا غيره)، ومن الأبعاد من رأس الملف (الضلع الأطول 16 إلى 512، والأقصر 16 على
// الأقل)، ومن الحجم (100 كيلوبايت على الأكثر). والحذف لا يحذف الصف: bytes NULL وsize 0 وver فارغ. وكلاهما في سجل التدقيق بالبصمة
// والحجم، لا بالصورة. بلا مكتبة: قراءة الأبعاد من رأس كل نوع.
import crypto from 'node:crypto';
import { withStoreTx } from '../db/store-lock.ts';
import { clientOf } from '../db/client-of.ts';
import { srv } from '../i18n/srv.ts';
import { audit } from './ops.ts';
import { BillingError } from './billing.ts';

export const MAX_BYTES = 102400, MAX_SIDE = 512, MIN_SIDE = 16;
// أطول نص data: مقبول: بايتات MAX_BYTES بـ base64 مع بادئة أطول نوع. وما فوقه يُرفض قبل فك الترميز.
export const MAX_CHARS = 'data:image/jpeg;base64,'.length + Math.ceil(MAX_BYTES / 3) * 4;
const DATA_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
type Mime = 'image/png' | 'image/jpeg' | 'image/webp';

/** الأبعاد من رأس الملف، أو null إن لم يكن الملف من النوع المعلن أو كان رأسه ناقصاً. */
export function dims(b: Buffer, mime: Mime): { w: number; h: number } | null {
  if (mime === 'image/png') {
    if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a || b.toString('latin1', 12, 16) !== 'IHDR') return null;
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  }
  if (mime === 'image/jpeg') {
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1]!;
      if (m === 0xff) { i++; continue; }
      if (m === 0xd9 || m === 0xda) return null; // نهاية الصورة أو بدء البيانات قبل رأس الإطار
      const len = b.readUInt16BE(i + 2);
      if (len < 2) return null;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      i += 2 + len;
    }
    return null;
  }
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
  const chunk = b.toString('latin1', 12, 16);
  if (chunk === 'VP8 ') {
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    return { w: 1 + (((b[22]! & 0x3f) << 8) | b[21]!), h: 1 + (((b[24]! & 0x0f) << 10) | (b[23]! << 2) | ((b[22]! & 0xc0) >> 6)) };
  }
  if (chunk === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  return null;
}

/** يتحقق من نص data: ويعيد الصورة، أو يرمي: 413 LOGO_TOO_BIG للحجم، و400 LOGO_INVALID لغيره. */
export function parse(input: unknown): { mime: Mime; bytes: Buffer; hash: string; w: number; h: number } {
  if (typeof input !== 'string') throw new BillingError('LOGO_INVALID', srv('logo.invalid'), 400);
  if (input.length > MAX_CHARS) throw new BillingError('LOGO_TOO_BIG', srv('logo.too_big'), 413);
  const m = input.match(DATA_RE);
  if (!m) throw new BillingError('LOGO_INVALID', srv('logo.invalid'), 400);
  const mime = m[1] as Mime, b64 = m[2]!, bytes = Buffer.from(b64, 'base64');
  if (bytes.toString('base64') !== b64) throw new BillingError('LOGO_INVALID', srv('logo.invalid'), 400); // base64 صارم
  if (bytes.length > MAX_BYTES) throw new BillingError('LOGO_TOO_BIG', srv('logo.too_big'), 413);
  const d = dims(bytes, mime);
  if (!d || Math.max(d.w, d.h) > MAX_SIDE || Math.min(d.w, d.h) < MIN_SIDE) throw new BillingError('LOGO_INVALID', srv('logo.invalid'), 400);
  return { mime, bytes, hash: crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16), ...d };
}

/** رفع الشعار أو حذفه ({logo: ''})، للمالك وحده (المسار)، في معاملة المتجر المقفلة، مع سطر في سجل التدقيق. */
export async function save(db: any, store: string, user: string, logo: unknown, now = Date.now()): Promise<{ hash: string; size: number }> {
  const img = logo === '' ? null : parse(logo);
  return withStoreTx(db, store, null, async (tx: any) => {
    const cur = await tx.one('SELECT ver FROM store_logos WHERE store_id=?', [store]);
    if (!img && (!cur || !cur.ver)) return { hash: '', size: 0 }; // لا شعار أصلاً: لا شيء يُكتب
    if (img && cur && cur.ver === img.hash) return { hash: img.hash, size: img.bytes.length }; // الصورة نفسها
    const row = img ? [img.mime, img.bytes, img.hash, img.bytes.length] : ['', null, '', 0];
    if (cur) await tx.run('UPDATE store_logos SET mime=?,bytes=?,ver=?,size=?,updated_at=? WHERE store_id=?', [...row, now, store]);
    else await tx.run('INSERT INTO store_logos(store_id,mime,bytes,ver,size,updated_at) VALUES(?,?,?,?,?,?)', [store, ...row, now]);
    await tx.run('UPDATE stores SET logo_ver=? WHERE id=?', [img ? img.hash : '', store]);
    await audit(db, store, user, img ? '\u0631\u0641\u0639 \u0634\u0639\u0627\u0631 \u0627\u0644\u0645\u062d\u0644' : '\u062d\u0630\u0641 \u0634\u0639\u0627\u0631 \u0627\u0644\u0645\u062d\u0644',
      img ? `${img.w}\u00d7${img.h} \u00b7 ${img.bytes.length} B \u00b7 ${img.hash}` : String(cur.ver), now, tx);
    return { hash: img ? img.hash : '', size: img ? img.bytes.length : 0 };
  });
}

/** الصورة لمستخدمي المتجر، أو null بلا شعار. */
export async function read(db: any, store: string): Promise<{ mime: string; bytes: Buffer; hash: string } | null> {
  const r: any = await clientOf(db).one('SELECT mime,bytes,ver FROM store_logos WHERE store_id=?', [store]);
  if (!r || !r.bytes || !r.ver) return null;
  return { mime: r.mime, bytes: Buffer.isBuffer(r.bytes) ? r.bytes : Buffer.from(r.bytes), hash: r.ver };
}
