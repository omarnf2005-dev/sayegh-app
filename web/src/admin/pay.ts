// M3.8.3 (خطة M3.8): ما تعرضه المدفوعات في لوحة المنصة بلا React، كـ paymentsView في public/admin.html: التبويبات الثلاثة، ولون حالة الطلب
// (PCOL) وحالة الاسترداد، وأعلام طلب الاسترداد بنصّها، وأثر الاسترداد على الاشتراك، وحمولة البحث، و«التالي» في المراجعة واحداً واحداً
// (التصميم المعتمد على الهاتف: «قبول وتفعيل» و«رفض مع سبب» و«التالي»).
import { money } from './subs.ts';
import { t } from '../i18n/ar-admin.ts';

export type PayTab = 'orders' | 'refunds' | 'methods';
export const TABS: ReadonlyArray<readonly [PayTab, string]> = [['orders', t('adm_pay_m.1')], ['refunds', t('adm_pay_m.2')], ['methods', t('adm_pay_m.3')]];
export const tabOf = (v: string | null): PayTab => (TABS.some(([k]) => k === v) ? (v as PayTab) : 'orders');

/** لون حالة طلب الدفع بلغة وسم الحالة (StatusTag)، كـ PCOL في القديمة. */
export const PCOL: Record<string, string> = { pending: 'trial', submitted: 'grace', approved: 'active', rejected: 'readonly', expired: 'readonly', cancelled: 'readonly' };
/** حالة طلب الاسترداد ولونها كما في القديمة. */
export const RS: Record<string, string> = { new: 'جديد', approved: t('adm_pay_m.4'), rejected: t('adm_pay_m.5') };
export const RCOL: Record<string, string> = { new: 'grace', approved: 'active', rejected: 'readonly' };
/** أثر اعتماد الاسترداد على الاشتراك، بترتيب القديمة وأولها الافتراضي. */
export const RX: ReadonlyArray<readonly [string, string]> = [
  ['stop_renewal', t('adm_pay_m.6')],
  ['cancel_now', t('adm_pay_m.7')],
  ['none', t('adm_pay_m.8')],
];

export type RefundFlag = { flag: string; orders?: unknown[]; claimed?: number; expected?: number };
/** نص علم طلب الاسترداد كـ refundOpen. */
export function refundFlag(f: RefundFlag): string {
  if (f.flag === 'duplicate_candidate') return t('adm_pay_m.9') + (f.orders || []).length + ')';
  if (f.flag === 'claimed_differs') return t('adm_pay_m.10') + ' ' + money(f.claimed) + ' ' + t('adm_pay_m.11') + ' ' + money(f.expected);
  return f.flag;
}

export type PayFilter = { status: string; q: string; page: number };
/** القديمة تبدأ بما ينتظر المراجعة. */
export const PAY_DEFAULT: PayFilter = { status: 'submitted', q: '', page: 1 };
export const payQuery = (f: PayFilter): string => new URLSearchParams({ status: f.status, q: f.q, page: String(f.page) }).toString();

/** طريقة عرض الإيصال المرفق من نوع رد الخادم (طلب المنسّق على #278): الصور الثلاث التي يقبلها الخادم وحدها صورةً، وPDF رابطاً يُبنى
 * دائماً بنوع application/pdf، وغيرهما (HTML أو SVG مثلاً) بلا رابط ولا صورة، حتى لا يُعرض ملف مرفوع كصفحة من أصل اللوحة. */
export const PROOF_IMAGES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
export const UNSUPPORTED = t('adm_pay_m.12');
export function proofKind(type: string): 'image' | 'pdf' | null {
  const tv = type.split(';')[0]!.trim().toLowerCase();
  return PROOF_IMAGES.includes(tv) ? 'image' : tv === 'application/pdf' ? 'pdf' : null;
}

/** المبلغ المُدّعى مخالف للمطلوب (يُلوَّن كالقديمة). */
export const claimedDiffers = (o: { amount_claimed: number | null; amount_iqd: number }): boolean => o.amount_claimed != null && o.amount_claimed !== o.amount_iqd;

/** الطلب التالي بانتظار المراجعة بعد id بترتيب القائمة يوم فُتحت المراجعة (order)، ثم من أولها، ولا يعود إلى id نفسه. والحالة من القائمة كما
 * قُرئت آخر مرة (rows): ما قُضي فيه، أو غاب عنها بعد القراءة، لا يُعرض؛ وnull حين لا غيره. */
export function nextOf(order: readonly string[], rows: ReadonlyArray<{ id: string; status: string }>, id: string): string | null {
  const i = order.indexOf(id), seq = i < 0 ? order : [...order.slice(i + 1), ...order.slice(0, i)];
  const waiting = new Set(rows.filter((r) => r.status === 'submitted').map((r) => r.id));
  return seq.find((x) => waiting.has(x)) ?? null; // seq بلا id نفسه
}
