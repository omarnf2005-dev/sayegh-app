// M3.9.5 (خطة M3.9، القرار 7): «استيراد البيانات» بلا React، كما csvParse وyes وimRead وimGo في public/mods1.js، للمالك وحده كما NAV.
// csvParse حرفياً، والتحقق سطراً بسطر برسائل القديمة نفسها، والعيار من المعتمد والمنشأ من المفعّل (activeOrigins كـ actOrg)، والوزن
// بلا تقريب. وفوقها ما يرفضه الخادم في item.add وcustomer.set قبل الطابور (الاسم فوق 80 حرفاً، والوزن فوق 100,000 غرام، ومنشأ الكسر)،
// برسائل القديمة نفسها، بدل أن تُرفض العملية عند المزامنة. ثم «استيراد N سجل» إلى الطابور في كتابة واحدة، كـ imGo.
import { enqueueMany, uid, type State, type Storage } from '../client/index.ts';
import { waNum } from './customers.ts';
import { CAR } from './format.ts';
import { activeOrigins, g, SCRAP } from './items.ts';
import { t } from '../i18n/t.ts';

export type Kind = 'inv' | 'cu';
export type InvRow = { id: string; name: string; w: number; k: number; origin: string; stamped: boolean; barcode?: string };
export type CuRow = { id: string; name: string; phone: string; id_no: string; notes: string };
export type Read = { rows: (InvRow | CuRow)[]; errs: string[] };
export const NAME_MAX = 80, W_MAX = 100000, ERRS_SHOWN = 8;
export const canSee = (s: State): boolean => s.auth?.user.role === 'owner';
export const HEAD: Record<Kind, { title: string; cols: string; ex: string }> = {
  inv: { title: t('import_m.1'), cols: t('import_m.2'), ex: t('import_m.3') },
  cu: { title: t('import_m.4'), cols: t('import_m.5'), ex: t('import_m.6') },
};

/** csvParse كما هو: الفاصلة والجدولة والفاصلة المنقوطة، والاقتباس بـ "، و"" داخله، وحذف BOM، والسطر الفارغ لا يُعدّ. */
export function csvParse(tv: string): string[][] {
  const rows: string[][] = []; let r: string[] = [], c = '', q = false; tv = tv.replace(/^\ufeff/, '');
  for (let i = 0; i < tv.length; i++) {
    const ch = tv[i];
    if (q) { if (ch === '"' && tv[i + 1] === '"') { c += '"'; i++; } else if (ch === '"') q = false; else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t' || ch === ';') { r.push(c); c = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && tv[i + 1] === '\n') i++; r.push(c); c = ''; if (r.some((x) => x.trim())) rows.push(r); r = []; }
    else c += ch;
  }
  r.push(c); if (r.some((x) => x.trim())) rows.push(r);
  return rows;
}
// L.12.8: «بەڵێ» و«مۆرکراو» بالكردية أيضاً، لأن مثال الملف في الشاشة الكردية يكتبها (import_m.3)، وما سواها كما في public/ تماماً.
export const yes = (s: unknown): boolean => /^(نعم|yes|y|1|true|موسوم|بەڵێ|مۆرکراو)$/i.test(String(s || '').trim());

/** imRead بعد قراءة الملف: السطر الأول عناوين، ورقم السطر في الملف (من 2) في كل رسالة. */
export function readRows(s: State, kind: Kind, text: string): Read {
  const rows = csvParse(text).slice(1), out: (InvRow | CuRow)[] = [], errs: string[] = [], orgs = activeOrigins(s.orgs, s.wages);
  rows.forEach((x, i) => {
    const n = i + 2, v = (j: number) => (x[j] ?? '').trim();
    if (kind === 'inv') {
      const name = v(0), w = v(1), k = v(2), o = v(3), W = +w, K = +k;
      if (!name || !(W > 0) || name.length > NAME_MAX || W > W_MAX) return void errs.push(t('import_m.7', { n }));
      if (!CAR.includes(K)) return void errs.push(t('import_m.8', { n, k }));
      if (!orgs.includes(o) || o === SCRAP) return void errs.push(t('import_m.9', { n, o }));
      const it: InvRow = { id: uid(), name, w: W, k: K, origin: o, stamped: yes(v(4)) };
      if (v(5)) it.barcode = v(5);
      out.push(it);
    } else {
      const name = v(0), ph = v(1);
      if (!name || name.length > NAME_MAX) return void errs.push(t('import_m.10', { n }));
      const p = waNum(s, ph);
      if (ph && (p.length < 8 || p.length > 15)) return void errs.push(t('import_m.11', { n }));
      out.push({ id: uid(), name, phone: p, id_no: v(2), notes: v(3) });
    }
  });
  return { rows: out, errs };
}
export const summary = (r: Read): string => t('import_m.summary', { n: r.rows.length, errs: r.errs.length ? ' · ' + t('import_m.errs', { n: r.errs.length }) : '' });

/** imGo: كل سطر إلى الطابور بوصف القديمة، والقطعة في أول المخزون والزبون في أول الزبائن، في كتابة واحدة. يعيد عدد ما أُضيف. */
export function importRows(storage: Storage, kind: Kind, rows: readonly (InvRow | CuRow)[]): number {
  if (!rows.length) return 0;
  const list = rows.map((x) => (kind === 'inv'
    ? { type: 'item.add', payload: { item: { ...x } }, detail: t('import_m.12', { name: x.name, v1: g((x as InvRow).w), k: (x as InvRow).k }) }
    : { type: 'customer.set', payload: { ...x }, detail: x.name + ' ' + t('import_m.13') }));
  enqueueMany(storage, list, (s) => {
    for (const x of rows) {
      if (kind === 'inv') { const it = x as InvRow; (s.items as unknown[]).unshift({ ...it, status: 'جديد', stamp_no: null, barcode: it.barcode || 'GD' + it.id.slice(0, 8), note: '', branch: (typeof s.myBr === 'string' && s.myBr) || 'main' }); }
      else (s.cu as unknown[]).unshift({ ...x, active: true });
    }
  });
  return rows.length;
}
export const done = (n: number): string => t('import_m.14', { n });
