// INV.7 (docs/migration-plan.md «12. INV»): منطق شاشة مرتجع البيع بلا React. المرتجع عملية sale.return (INV.4) من فاتورة بيع مرقّمة
// قرأها الجهاز من /invoices?op=1، ومعرّف الفاتورة فيها 'inv-' + op_id (ops.ts). يُرجعها المالك في أي فرع، ومدير الفرع في فرعه وحده
// (myBr من /state)، ولا يرجعها البائع ولا المحاسب. والقطعة التي أُرجعت لا تُختار، والمبلغ مجموع ما بيعت به القطع المختارة (والخادم يحسبه
// من الفاتورة نفسها، فلا يُرسل)، ورسائل الرفض قبل الطابور هي رسائل الخادم حرفياً.
import { ApiError, type Api, type State } from '../client/index.ts';
import type { Invoice } from './Receipt.tsx';
import { t } from '../i18n/t.ts';

export type InvRet = { no: string; t: number; total: number; items: string[]; verify_token?: string }; // L.13.3: رمز التحقق من الخادم
export const RETURN_OP = 'sale.return';

const lines = (inv: Invoice) => (Array.isArray(inv.lines) ? inv.lines : []);
export const lineId = (l: Invoice['lines'][number]): string => String(l.item.id || '');
export const invoiceId = (inv: Invoice): string => 'inv-' + inv.op_id;
export const rets = (inv: Invoice): InvRet[] => (Array.isArray(inv.returns) ? inv.returns : []);

/** القطع التي أُرجعت من الفاتورة: معرّف القطعة إلى رقم مرتجعها. */
export function returned(inv: Invoice): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of rets(inv)) for (const id of r.items) m.set(String(id), r.no);
  return m;
}

/** مرتجع من هذه الفاتورة ينتظر المزامنة على هذا الجهاز. */
export const pendingReturn = (s: State, inv: Invoice): boolean =>
  (Array.isArray(s.outbox) ? s.outbox : []).some((o) => o.type === RETURN_OP && (o.payload as { invoice_id?: string } | null)?.invoice_id === invoiceId(inv));

/** هل يُرجع هذا المستخدم من هذه الفاتورة الآن؟ بيع مرقّم من الخادم، وقطعة لم تُرجع بعد، ولا مرتجع ينتظر المزامنة. */
export function canReturn(s: State, inv: Invoice): boolean {
  const role = s.auth?.user.role;
  if (inv.type !== 'sale' || !inv.no || !inv.op_id) return false;
  if (role !== 'owner' && !(role === 'manager' && (inv.branch_id || 'main') === String(s.myBr || 'main'))) return false;
  const done = returned(inv);
  return lines(inv).some((l) => lineId(l) && !done.has(lineId(l))) && !pendingReturn(s, inv);
}

/** المبلغ المردود نقداً: ما بيعت به القطع المختارة. */
export const refundOf = (inv: Invoice, ids: readonly string[]): number =>
  lines(inv).filter((l) => ids.includes(lineId(l))).reduce((a, l) => a + l.total, 0);

/** رسالة الرفض قبل الطابور كما sale.return في ops.ts، أو ''. */
export function returnProblem(inv: Invoice, ids: readonly string[]): string {
  if (!ids.length) return t('returns.1');
  if (new Set(ids).size !== ids.length) return t('returns.2');
  const sold = new Set(lines(inv).map(lineId)), done = returned(inv);
  if (ids.some((id) => !sold.has(id))) return t('returns.3');
  if (ids.some((id) => done.has(id))) return t('returns.4');
  return '';
}

export const returnPayload = (inv: Invoice, ids: readonly string[]) => ({ invoice_id: invoiceId(inv), item_ids: [...ids] });

// مرتجع لفاتورة أقدم (قرار المالك 2026-12-31: «2أ»): القائمة تعرض آخر 7 أيام، فيجد المالك أو مدير الفرع فاتورة بيع أقدم برقمها من الخادم
// (/invoices?op=1&no=، حتى سنة، ومدير الفرع فرعه وحده) ثم يفتح شاشة المرتجع نفسها. يحتاج اتصالاً، ولا يُكتب شيء في التخزين.
export const canFindOlder = (s: State): boolean => s.auth?.user.role === 'owner' || s.auth?.user.role === 'manager';
export const OLDER_NONE = t('returns.5');
/** فاتورة البيع بهذا الرقم، أو رسالة: لا فاتورة، أو رسالة الخادم، أو الاتصال. */
export async function findOlder(api: Api, no: string): Promise<Invoice | string> {
  const n = no.trim();
  if (!n) return OLDER_NONE;
  try {
    const r = await api('GET', '/invoices?op=1&no=' + encodeURIComponent(n));
    const inv = ((r.body.rows as Invoice[]) || []).find((x) => x.type === 'sale' && x.no === n && !!x.op_id);
    return inv || OLDER_NONE;
  } catch (e) { return e instanceof ApiError && !e.net ? e.message : t('returns.6'); }
}
