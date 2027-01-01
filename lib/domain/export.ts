// P3-S.3 (docs/migration-plan.md «P3-S: PR plan»): تصدير بيانات المتجر كاملة، بلا HTTP. القرار 4: «البيانات لا تُحذف أبداً، والتصدير
// متاح دائماً»، ود5 ود7 (موافقة المالك الصريحة 2026-12-25): يشمل صور هوية الزبائن مع تنبيه أن الملف حسّاس، ومتاح للمتجر المنتهي والموقوف.
// كل جدول بأعمدة مسمّاة (قائمة سماح، لا SELECT *)، فلا يخرج سر: تجزئات كلمات المرور وبذور TOTP وتجزئات مفاتيح API ورموز البوابتين
// ومفتاح IQWealth المشفَّر ومراجع الدفع لدى المزوّد وملاحظات المنصة (SEC-1 وSEC-6 وSEC-7). وكل عمود في جدول مصدَّر إما في cols وإما
// في hide بسببه، وكل جدول متجر إما مصدَّر وإما في EXCLUDED بسببه، ويحرس ذلك test-pg/export-data.test.js من القاعدة نفسها.
// يُكتب مجرىً: جدولاً بعد جدول، ودفعات بمفتاح الجدول (keyset)، فلا يُحمَّل المتجر كله في الذاكرة. ويُستدعى في سياق المتجر.
import { clientOf } from '../db/client-of.ts';
import { eventOut } from './subscription.ts';

type Rec = Record<string, any>;
type Spec = { cols: string[]; key: string[]; order?: string; hide?: Record<string, string>; batch?: number; from?: 'id' | 'order'; map?: (r: Rec) => Rec };
const PORTAL = 'رمز رابط البوابة: يفتحها لمن يحمله، ويُنشأ من جديد في التطبيق';
// L.13.3: رمز التحقق من الإيصال يفتح صفحته العامة لمن يحمله، كرمز البوابة، فلا يخرج في ملف التصدير
const VERIFY = 'receipt verification code (L.13.3): it opens the public receipt page for whoever holds it, so it stays on the printed paper';

// الترتيب: المتجر وإعداده، ثم المخزون والبيع، ثم الزبائن والموردون والورشة، ثم السجلات والاشتراك والمدفوعات
const SPEC: Record<string, Spec> = {
  stores: { from: 'id', key: ['id'], cols: ['id', 'name', 'seq', 'stamp_fee', 'aml_usd', 'usd_rate', 'created_at', 'scrap_pct', 'mithqal_g', 'currency', 'dial_code', 'manager_wa', 'waste_max_pct', 'po_tol_pct', 'lead_days', 'conc_pct', 'pos_verify', 'tpl', 'price_source', 'iqw_license', 'iqw_interval', 'iqw_status', 'iqw_pause_until', 'iqw_override_h', 'aml_enforce', 'labels_on', 'label_size', 'label_code', 'label_dpi', 'label_dx',
    'inv_address', 'inv_phone', 'inv_license', 'inv_tax_no', 'inv_policy', 'inv_stamp', 'inv_show', 'inv_kurdistan', 'inv_qr', 'logo_ver', 'logo_docs', 'logo_header', 'logo_grey', 'iqw_review'],
    hide: { iqw_key: 'مفتاح IQWealth المشفَّر (SEC-1)' } },
  branches: { key: ['id'], cols: ['id', 'name', 'active', 'no'] }, // INV.2: no
  users: { key: ['id'], cols: ['id', 'name', 'role', 'active', 'branch_id', 'totp_on', 'email', 'has_pw', 'last_login_at'],
    hide: { salt: 'ملح كلمة المرور', hash: 'تجزئة كلمة المرور', totp_secret: 'بذرة التحقق الثنائي (SEC-6)', google_sub: 'معرّف حساب Google للدخول',
      sess_ver: 'إصدار جلسات الحساب (FX.6، SEC-4)', sess_keep: 'جلسة الجهاز الذي غيّر الحساب بنفسه (FX.6، SEC-4)',
      totp_step: 'L4: the last two-factor time step accepted at sign-in, internal state' } },
  user_names: { key: ['name'], cols: ['name', 'user_id', 't'] }, // BM.2
  doc_counters: { key: ['branch_id', 'kind', 'year'], cols: ['branch_id', 'kind', 'year', 'n'] }, // INV.2
  // L.1 (0027): الشعار نفسه، والصورة base64 في الملف كما تُرفع
  store_logos: { key: ['updated_at'], cols: ['mime', 'bytes', 'ver', 'size', 'updated_at'], map: (r) => ({ ...r, bytes: r.bytes ? Buffer.from(r.bytes).toString('base64') : null }) },
  origins: { key: ['name'], cols: ['name', 'active'] },
  wages: { key: ['origin', 'k'], cols: ['origin', 'k', 'fee'] },
  price_history: { key: ['id'], cols: ['id', 't', 'k', 'price', 'by', 'source'] },
  items: { key: ['id'], cols: ['id', 'name', 'w', 'k', 'origin', 'status', 'stamped', 'stamp_no', 'barcode', 'note', 'ver', 'updated_at', 'cost', 'added_at', 'branch_id', 'pub'] },
  item_labels: { key: ['item_id'], cols: ['item_id', 't', 'by', 'n'] },
  message_deliveries: { key: ['message_id', 'channel'], cols: ['message_id', 'channel', 'delivered_at'] }, // P4-S.1
  message_reads: { key: ['message_id', 'user_id', 'action'], cols: ['message_id', 'user_id', 'action', 't'] },
  invoices: { key: ['id'], cols: ['id', 'no', 'type', 't', 'by', 'lines', 'total', 'pay', 'card_no', 'received', 'customer', 'ex_ref', 'device', 'cust_id', 'branch_id', 'aml_flag', 'print_mode', 'card_bank', 'card_last4', 'recorded_at'], hide: { verify_token: VERIFY } },
  invoice_lines: { key: ['invoice_id', 'line_no'], cols: ['invoice_id', 'line_no', 'item_id', 'gp', 'gp_t', 'wage_override', 'fee', 'cost', 'metal', 'wage', 'stamp', 'total', 'detail'] },
  sale_returns: { key: ['id'], cols: ['id', 'no', 'invoice_id', 't', 'by', 'total', 'branch_id', 'device', 'recorded_at'], hide: { verify_token: VERIFY } }, // INV.4؛ وrecorded_at منذ INV.8
  sale_return_lines: { key: ['return_id', 'line_no'], cols: ['return_id', 'line_no', 'invoice_id', 'item_id', 'total'] },
  pos_tx: { key: ['tx_id'], cols: ['tx_id', 'amount', 't', 'used_by'] },
  goaml: { key: ['invoice_no'], cols: ['invoice_no', 'status', 'ref', 't', 'by'] },
  customers: { key: ['id'], batch: 25, cols: ['id', 'name', 'phone', 'id_no', 'notes', 'id_image', 'created_at', 'active'], hide: { token: PORTAL } }, // د5: صور الهوية
  amanat: { key: ['item_id'], batch: 50, cols: ['item_id', 'customer', 'phone', 'reason', 'due', 'signature', 't', 'returned_at', 'returned_by', 'cust_id'] },
  wa_queue: { key: ['id'], cols: ['id', 't', 'cust_id', 'supplier_id', 'workshop_id', 'phone', 'text', 'kind', 'ref', 'status', 'by', 'updated_t'] },
  suppliers: { key: ['id'], cols: ['id', 'name', 'phone', 'notes', 'active'] },
  purchase_orders: { key: ['id'], cols: ['id', 'no', 'supplier_id', 'currency', 'fx_rate', 'lines', 'shipping', 'fees', 'due', 'status', 'created_t', 'received_t', 'by'] },
  po_receipts: { key: ['id'], cols: ['id', 'po_id', 't', 'by', 'w_total', 'value_iqd', 'extra_iqd', 'unstamped', 'pieces', 'closing', 'detail', 'note'] },
  supplier_payments: { key: ['id'], cols: ['id', 'supplier_id', 't', 'amount', 'note', 'by'] },
  rec_feedback: { key: [], order: 't,cat,accepted', cols: ['cat', 'accepted', 't'] }, // بلا مفتاح: صفوف قليلة (ردّ المالك على توصية)، دفعة واحدة
  workshops: { key: ['id'], cols: ['id', 'name', 'phone', 'active'], hide: { token: PORTAL } },
  work_orders: { key: ['id'], cols: ['id', 'no', 'workshop_id', 't_sent', 'due', 'w_in', 'k', 'descr', 'w_expected', 'item_ids', 'status', 'gp_in', 'received_t', 'w_out', 'loss_g', 'loss_pct', 'fee', 'total_cost', 'late_days', 'note', 'by', 'branch_id'] },
  api_keys: { key: ['id'], cols: ['id', 'name', 'prefix', 'sandbox', 'scopes', 'created_at', 'last_used', 'active'], hide: { key_hash: 'تجزئة مفتاح API (SEC-1)' } },
  audit: { key: ['seq'], cols: ['seq', 't', 'type', 'user', 'det', 'prev', 'hash', 'branch_id'] }, // BM.4: branch_id // hash هنا سلسلة التدقيق، لا سر: بها يُتحقّق من السجل
  reviews: { key: ['seq'], cols: ['seq', 'by', 't'] },
  conflicts: { key: ['id'], cols: ['id', 'op_id', 'reason', 'op', 'status', 't', 'resolved_by', 'note', 'branch_id'] }, // BM.4: branch_id
  legal_acceptances: { key: ['id'], cols: ['id', 'user_id', 'kind', 'version', 'accepted_at', 'ip'] },
  subscriptions: { key: [], order: 'started_at', cols: ['plan_id', 'kind', 'period', 'price_snapshot', 'started_at', 'trial_ends_at', 'period_start', 'period_end', 'grace_ends_at', 'suspended', 'suspended_at', 'cancel_at_period_end', 'cancel_reason', 'cancel_note', 'cancel_requested_at', 'pending_plan_id', 'pending_period', 'last_status', 'updated_at'],
    hide: { suspended_reason: 'ملاحظة مدير المنصة عن الإيقاف', notes: 'ملاحظات مدير المنصة' } },
  subscription_events: { key: ['id'], cols: ['id', 't', 'type', 'actor', 'reason', 'before', 'after'], map: (r: Rec) => ({ id: r.id, ...eventOut(r) }) }, // actor يُقرأ ليُعرف الفاعل، ولا يُكتب
  payment_orders: { key: ['id'], cols: ['id', 'kind', 'plan_id', 'period', 'amount_iqd', 'price_snapshot', 'status', 'created_by', 'created_at', 'expires_at', 'submitted_at', 'decided_at', 'decision_reason', 'receipt_no', 'list_price_iqd', 'discount_iqd', 'coupon_code'], // C.1: خصم الكوبون
    hide: { provider: 'المزوّد', provider_ref: 'مرجع الدفع لدى المزوّد (SEC-7)', idempotency_key: 'مفتاح منع التكرار الداخلي', decided_by: 'اسم مدير المنصة' } },
  payment_submissions: { from: 'order', key: ['id'], cols: ['id', 'order_id', 'method', 'reference_no', 'paid_at', 'amount_claimed', 'proof_mime', 'policy_version', 'submitted_by', 'submitted_at'],
    hide: { proof_path: 'مسار ملف الإيصال على الخادم', proof_hash: 'بصمة الإيصال لكشف التكرار', flags: 'إشارات مراجعة المنصة' } },
  // لقطة الإيصال تحمل approved_by (اسم مدير المنصة الذي اعتمد الدفع، payments.ts)، فتُحذف منها (ملاحظة المنسّق على #312)
  receipts: { key: ['no'], cols: ['no', 'order_id', 'issued_at', 'amount_iqd', 'snapshot'], map: (r: Rec) => ({ ...r, snapshot: withoutAdmin(r.snapshot) }) },
  coupon_redemptions: { key: ['id'], cols: ['id', 'coupon_id', 'order_id', 'status', 'list_price_iqd', 'discount_iqd', 'created_at', 'decided_at'] }, // C.1 (0026)
  refund_requests: { key: ['id'], cols: ['id', 'order_id', 'reason', 'details', 'status', 'decision_reason', 'refund_amount', 'refund_method', 'refunded_at', 'subscription_action', 'created_by', 'created_at', 'updated_at'],
    hide: { decided_by: 'اسم مدير المنصة', refund_ref: 'مرجع تحويل الاسترداد (SEC-7)', flags: 'إشارات مراجعة المنصة' } },
};
function withoutAdmin(snapshot?: any) {
  let o: Rec; try { o = JSON.parse(snapshot); } catch { return snapshot; }
  if (!o || typeof o !== 'object') return snapshot;
  const { approved_by, ...rest } = o; void approved_by;
  return JSON.stringify(rest);
}
// جداول المتجر التي لا تُصدَّر، بسببها
const EXCLUDED: Record<string, string> = {
  store_meta: 'ملاحظات مدير المنصة ووسومه عن المتجر',
  changes: 'تغذية المزامنة الداخلية للأجهزة، ومحتواها في جداولها',
  ops: 'سجل منع تكرار عمليات الأجهزة الداخلي، ونتائجها في جداولها',
};
const BATCH = 500;
// حدّ المعدل: تصدير واحد كل 10 دقائق لكل متجر، لأن التصدير ثقيل. كم بقي قبل التصدير التالي (0 = مسموح الآن).
const EXPORT_EVERY_MS = 10 * 60e3;
const exportWaitMs = (prev: number | null | undefined, now: number) => (prev == null ? 0 : Math.max(0, prev + EXPORT_EVERY_MS - now));
const NOTICE = 'هذا الملف يحوي بيانات حسّاسة: أسماء الزبائن وأرقام هواتفهم وهوياتهم وصورها وتواقيع الأمانات وفواتير المتجر. احفظه في مكان آمن ولا تشاركه.';

// شرط المفتاح بعد آخر صف: (a>?) OR (a=? AND b>?) ...، بالترتيب نفسه
function after(key: string[], last: Rec) {
  const ors: string[] = [], params: any[] = [];
  key.forEach((k, i) => { ors.push('(' + key.slice(0, i).map((p) => p + '=? AND ').join('') + k + '>?)'); key.slice(0, i + 1).forEach((p) => params.push(last[p])); });
  return { sql: ' AND (' + ors.join(' OR ') + ')', params };
}
function scope(s: Spec) {
  if (s.from === 'id') return 'id=?';
  if (s.from === 'order') return 'order_id IN (SELECT id FROM payment_orders WHERE store_id=?)';
  return 'store_id=?';
}

/** يكتب تصدير المتجر بـ write(نص) (وعدٌ يُنتظر، فالضغط الخلفي على المستدعي)، ويعيد عدد صفوف كل جدول. */
async function exportStore(db?: any, store?: any, write?: (s: string) => Promise<void>, now: number = Date.now()) {
  const c = clientOf(db), counts: Record<string, number> = {};
  await write!('{"format":"dhahab-export","version":1,"store_id":' + JSON.stringify(store) + ',"exported_at":' + now + ',"notice":' + JSON.stringify(NOTICE) + ',"excluded":' + JSON.stringify(EXCLUDED) + ',"tables":{');
  let firstTable = true;
  for (const [t, s] of Object.entries(SPEC)) {
    const cols = s.cols.join(','), order = s.key.length ? s.key.join(',') : s.order;
    await write!((firstTable ? '' : ',') + JSON.stringify(t) + ':['); firstTable = false;
    let last: Rec | null = null, n = 0;
    for (;;) {
      const k = last && s.key.length ? after(s.key, last) : { sql: '', params: [] };
      const lim = s.key.length ? ` LIMIT ${s.batch || BATCH}` : '';
      const rows = await c.all(`SELECT ${cols} FROM ${t} WHERE ${scope(s)}${k.sql} ORDER BY ${order}${lim}`, [store, ...k.params]);
      for (const r of rows) await write!((n++ ? ',' : '') + JSON.stringify(s.map ? s.map(r) : r));
      if (!s.key.length || rows.length < (s.batch || BATCH)) break;
      last = rows[rows.length - 1] as Rec;
    }
    counts[t] = n;
    await write!(']');
  }
  await write!('},"counts":' + JSON.stringify(counts) + '}');
  return counts;
}

export { SPEC, EXCLUDED, NOTICE, EXPORT_EVERY_MS, exportWaitMs, exportStore };
