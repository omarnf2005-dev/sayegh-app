// المستندات القانونية: شروط، خصوصية، استرداد — بإصدارات، ونشر غير قابل للتعديل، وتسجيل موافقة كل متجر
// M1.4.3 (docs/migration-plan.md, M1.4): نُقل من legal.js بلا تغيير منطق ولا حذف سطر. legal.js غلاف من سطر للاختبارات، والإنتاج يستورد
// هذا الملف. الأنواع تصف ولا تغيّر: معاملات الدوال وصفوف القاعدة من النوع any، كما في lib/domain/billing.ts.
import crypto from 'node:crypto';
import * as billing from './billing.ts';
import { clientOf } from '../db/client-of.ts';

type Rec = Record<string, any>;

const KINDS = ['terms', 'privacy', 'refund'];
const SIGNUP_KINDS = ['terms', 'privacy']; // تُشترط الموافقة عليها عند التسجيل إن كانت منشورة
const KIND_LABEL: Rec = { terms: 'شروط الاستخدام', privacy: 'سياسة الخصوصية', refund: 'سياسة الاسترداد' };
const iso = (t?: any) => new Date(t).toISOString().slice(0, 10);

const REFUND_V1 = `**سياسة الاسترداد — نظام «ذَهَب»**

تاريخ آخر تحديث: {last_updated}

توضّح هذه السياسة الضوابط المعتمدة لاسترداد مبالغ الاشتراكات والباقات في منصة «ذَهَب» لإدارة متاجر المصوغات الذهبية، وتُعدّ جزءاً مكملاً لشروط الاستخدام.

**1. الفترة التجريبية والقاعدة العامة للدفع**

يتيح نظام «ذَهَب» فترة تجريبية مجانية لمدة {trial_days} يوماً بميزات كاملة ليتمكن التاجر من تقييم ملاءمة النظام لمتجره قبل الدفع. بعد تفعيل الاشتراك المدفوع أو تجديده، تُعدّ المدفوعات غير قابلة للاسترداد بشكل عام مقابل المدة التي تم تفعيلها، باستثناء الحالات المحددة في البند التالي.

**2. الحالات المؤهلة للاسترداد**

يحق للمشترك طلب مراجعة واسترداد المبلغ في الحالات التالية:

- **تكرار الدفع بالخطأ:** خصم المبلغ أكثر من مرة لنفس فترة الاشتراك أو لنفس طلب التفعيل.
- **خطأ في قيمة التحصيل:** تحصيل مبلغ أعلى من السعر المعلن للباقة أو خطة الدفع المختارة.
- **عطل تقني جسيم من طرف المنصة:** توقف الخدمة الأساسية للنظام لفترة متصلة تتجاوز {outage_hours} ساعة بسبب خلل من جانب المنصة دون توفير بديل أو حل فعّال، ولم يرغب المشترك في تعويضه بأيام إضافية.

**3. الحالات غير المؤهلة للاسترداد**

لا يشمل الاسترداد الحالات التالية:

- انتهاء فترة الاشتراك أو استمرار تفعيل الحساب طوال دورة الفوترة.
- رغبة التاجر في التوقف أو تغيير الباقة بعد بدء فترة الاشتراك المدفوعة أو بعد انتهاء الفترة التجريبية.
- تعليق أو إيقاف الحساب بسبب مخالفة شروط الاستخدام أو إساءة استخدام النظام أو تقديم بيانات غير صحيحة.
- رسوم التحويل البنكي أو عمولات بوابات الدفع الخارجية (ما لم ينصّ القرار الإداري على خلاف ذلك).

**4. آلية تقديم الطلب ومدة المعالجة**

يُقدَّم طلب الاسترداد عبر قنوات الدعم المعتمدة في المنصة مع ذكر اسم المتجر، ورقم الفاتورة أو مرجع الدفع، وسبب الطلب. تتم مراجعة الطلب من قِبل الإدارة المختصة خلال {review_days_min} إلى {review_days_max} أيام عمل من تاريخ استلامه واستيفاء بياناته. عند اعتماد الاسترداد، يُحوَّل المبلغ خلال {payout_days_min} إلى {payout_days_max} أيام عمل عبر وسيلة الدفع الأصلية أو طريقة التحويل المتفق عليها، ويتم تحديث حالة الاشتراك وفق الإجراء المتفق عليه (إلغاء فوري أو إنهاء التجديد).

**5. تعديل السياسة**

تحتفظ إدارة منصة «ذَهَب» بحق تحديث هذه السياسة من وقت لآخر، ويُعمل بالنسخة المنشورة في المنصة للطلبات اللاحقة لتاريخ نشرها.`;

async function seed(db?: any, now: any = Date.now()) {
  const c = clientOf(db);
  if (await c.one("SELECT 1 FROM legal_documents WHERE kind='refund'")) return;
  await c.run("INSERT INTO legal_documents(id,kind,version,title,body,status,requires_reacceptance,published_at,created_by,created_at) VALUES(?,?,1,?,?,'published',0,?,?,?)",
    [crypto.randomUUID(), 'refund', KIND_LABEL.refund, REFUND_V1, now, 'system', now]);
}

// استبدال المتغيرات؛ المتغير المجهول يبقى كما هو ليظهر الخطأ بوضوح في المعاينة
async function render(db?: any, doc?: any) {
  const S = await billing.getSettings(db), vars: Rec = { ...S, last_updated: iso(doc.published_at || doc.created_at) };
  return String(doc.body).replace(/\{([a-z_]+)\}/g, (m?: any, k?: any) => (k in vars && typeof vars[k] !== 'object' ? String(vars[k]) : m));
}
const view = async (db?: any, d?: any) => d && { id: d.id, kind: d.kind, version: d.version, title: d.title, status: d.status, requires_reacceptance: !!d.requires_reacceptance, published_at: d.published_at, text: await render(db, d) };
const current = async (db?: any, kind?: any): Promise<Rec | null> => (await clientOf(db).one("SELECT * FROM legal_documents WHERE kind=? AND status='published' ORDER BY version DESC LIMIT 1", [kind])) || null;
const signupDocs = async (db?: any) => { const out = []; for (const k of SIGNUP_KINDS) { const d = await current(db, k); if (d) out.push(d); } return out; };

// ما يلزم أن يوافق عليه المتجر الآن: نشر جديد يتطلب إعادة موافقة، أو مستند تسجيل لم يوافَق عليه قط
async function pendingFor(db?: any, store?: any) {
  const last = async (kind?: any) => ((await clientOf(db).one('SELECT MAX(version) v FROM legal_acceptances WHERE store_id=? AND kind=?', [store, kind])) || {}).v || 0;
  const out = [];
  for (const k of SIGNUP_KINDS) { const d = await current(db, k); if (d && ((await last(d.kind)) === 0 || (d.requires_reacceptance && (await last(d.kind)) < d.version))) out.push(await view(db, d)); }
  return out;
}
async function record(db?: any, store?: any, userId?: any, docs?: any, ip: any = null, now: any = Date.now(), tx?: any) { // tx اختياري (3b PR 7، R3): من معاملة مقفلة للمتجر
  for (const d of docs) await (tx || clientOf(db)).run('INSERT INTO legal_acceptances(store_id,user_id,kind,version,accepted_at,ip) VALUES(?,?,?,?,?,?)', [store, userId || null, d.kind, d.version, now, ip]);
}
export { KINDS, SIGNUP_KINDS, KIND_LABEL, seed, render, view, current, signupDocs, pendingFor, record };
