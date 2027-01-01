// M3.0: إرسال الطابور إلى /sync/push كما sync() في core.js: دفعات من 50 من عمليات المتجر الحالي، والنتائج بالترتيب نفسه. المطبَّقة
// تنقل فاتورتها المحلية (invL) إلى المؤكَّدة (invS) برقمها، والمرفوضة أو المتعارضة تخرج من الطابور إلى rej، وكل نتيجة سطر في sl
// (آخر 100). والتعديل يقرأ التخزين من جديد قبل الكتابة، فعملية أضافتها الواجهة القديمة أثناء الإرسال تبقى في الطابور.
import type { Api } from './api.ts';
import { type Op, type Storage, load, update } from './store.ts';
import { mine } from './outbox.ts';
import { t } from '../i18n/t.ts';

// L.11: key وvars رمز رسالة الرفض وخاناتها إن كانت لها (lib/i18n/srv.ts)، وmessage النص العربي كما كان
export type OpResult = { status: string; message?: string; code?: string; key?: string; vars?: Readonly<Record<string, string | number>>; invoice_no?: string | number; verify_token?: string };
// L.12.17: رمز رسالة الرفض وخاناتها يُحفظان مع السطر، فيعرض «المراجعة» نصها بلغة الشاشة يوم تُفتح (srvText)، وmsg العربي كما كان.
const srvOf = (x: OpResult): { key?: string; vars?: OpResult['vars'] } => (x.message && typeof x.key === 'string' ? { key: x.key, ...(x.vars ? { vars: x.vars } : {}) } : {});
/** ما تعرضه «المراجعة» من فاتورة محلية رُفضت عمليتها: اسم كل قطعة ووزنها وعيارها ومبلغها، والإجمالي. لا زبون ولا بطاقة ولا رمز تحقق. */
export type RejInv = { lines: { name: string; w: number; k: number; total: number }[]; total: number };
function brief(e: Record<string, unknown>): RejInv {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const ls = Array.isArray(e.lines) ? (e.lines as Record<string, unknown>[]) : [];
  return { lines: ls.map((l) => { const it = (l && typeof l.item === 'object' && l.item ? l.item : {}) as Record<string, unknown>; return { name: String(it.name ?? ''), w: num(it.w), k: num(it.k), total: num(l && l.total) }; }), total: num(e.total) };
}
export type PushSummary = { sent: number; applied: number; rejected: OpResult[] };

const BATCH = 50;

export async function pushAll(storage: Storage, api: Api, label: (type: string) => string = (t) => t): Promise<PushSummary> {
  const sum: PushSummary = { sent: 0, applied: 0, rejected: [] };
  for (;;) {
    const s = load(storage);
    const batch: Op[] = mine(s).slice(0, BATCH); // بلا دخول لا عمليات (mine)
    if (!batch.length) return sum;
    const { body } = await api('POST', '/sync/push', { device: s.dev, ops: batch });
    const results = (Array.isArray(body.results) ? body.results : []) as OpResult[];
    if (results.length !== batch.length) throw new Error(t('sync.count_mismatch'));
    update(storage, (st) => {
      const done = new Set(batch.map((o) => o.op_id));
      results.forEach((x, i) => {
        const op = batch[i]!, ix = st.invL.findIndex((v) => v.op_id === op.op_id);
        st.sl.unshift({ t: Date.now(), type: label(op.type), status: x.status, msg: x.message || x.code || '', ...srvOf(x) });
        if (x.status === 'applied') {
          if (ix >= 0) { const e = st.invL.splice(ix, 1)[0]!; e.no = x.invoice_no; if (typeof x.verify_token === 'string') e.verify_token = x.verify_token; st.invS.unshift(e); } // M13: رمز جديد من الخادم حين تكرّر رمز الجهاز
        } else {
          const e = ix >= 0 ? st.invL.splice(ix, 1)[0]! : null;
          st.rej.unshift({ t: Date.now(), type: label(op.type), status: x.status, msg: x.message || x.code, ...srvOf(x), ...(e ? { inv: brief(e) } : {}) });
        }
      });
      st.sl.length = Math.min(st.sl.length, 100);
      st.outbox = st.outbox.filter((o) => !done.has(o.op_id));
    });
    sum.sent += batch.length;
    for (const x of results) if (x.status === 'applied') sum.applied++; else sum.rejected.push(x);
  }
}
