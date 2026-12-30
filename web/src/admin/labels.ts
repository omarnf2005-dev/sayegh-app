// M3.8.0 (docs/migration-plan.md «M3.8: PR plan»): تسميات لوحة مالك المنصة كما في public/admin.html حرفياً (SL وRL وPL وFL وAL وDS وPS
// وFLG وKL وRR والأقسام NAV بأدوارها)، ويطابقها test-pg/admin-web.test.js بقراءة القديمة نفسها. والخادم هو الحكم في كل صلاحية (القرار 4).

export type Role = 'owner' | 'support' | 'finance';
export type Admin = { id: string; name: string; role: Role };

export const SL: Record<string, string> = { trial: 'تجربة', active: 'فعّال', grace: 'سماح', readonly: 'قراءة فقط', expired: 'منتهي', suspended: 'موقوف', cancelled_pending: 'إلغاء مجدول', none: '—' };
export const RL: Record<Role, string> = { owner: 'مالك', support: 'دعم', finance: 'مالية' };
export const PL: Record<string, string> = { month: 'شهري', quarter: '3 أشهر', year: 'سنوي' };
export const FL: Record<string, string> = { workshop: 'الورشة', suppliers: 'الموردون', analytics: 'التحليلات', amanat: 'الأمانات', customers: 'الزبائن', api: 'واجهة API' };
export const AL: Record<string, string> = {
  'plan.create': 'إنشاء باقة', 'plan.update': 'تعديل باقة', 'settings.update': 'تعديل الإعدادات', 'subscription.extend': 'تمديد اشتراك',
  'subscription.trial': 'تغيير مدة التجربة', 'subscription.plan': 'تغيير باقة', 'subscription.suspend': 'إيقاف اشتراك', 'subscription.unsuspend': 'إعادة تفعيل',
  'subscriber.meta': 'بيانات المحل', 'legal.draft': 'مسودة مستند', 'legal.edit': 'تعديل مسودة', 'legal.publish': 'نشر مستند', 'admin.create': 'إنشاء مدير',
  'admin.update': 'تعديل مدير', 'admin.login': 'دخول', 'payment.approve': 'اعتماد دفعة', 'payment.reject': 'رفض دفعة', 'refund.decide': 'قرار استرداد',
  'method.create': 'إضافة طريقة دفع', 'method.update': 'تعديل طريقة دفع',
};
export const DS: Record<string, string> = { draft: 'مسودة', published: 'منشور', archived: 'مؤرشف' };
export const PS: Record<string, string> = { pending: 'بانتظار الدفع', submitted: 'بانتظار المراجعة', approved: 'معتمد', rejected: 'مرفوض', expired: 'منتهي', cancelled: 'ملغى' };
export const FLG: Record<string, string> = { amount_mismatch: 'مبلغ مخالف', duplicate_proof: 'إيصال مكرر' };
export const KL: Record<string, string> = { subscribe: 'اشتراك', renew: 'تجديد', upgrade: 'ترقية' };
export const RR: Record<string, string> = { duplicate: 'تكرار الدفع', wrong_amount: 'خطأ في المبلغ', outage: 'عطل جسيم' };

/** أقسام اللوحة بأدوارها كـ NAV في القديمة، بترتيبها، ومعها «التحليلات» بعد «المشتركون» (P5-U.2، لأدوار المنصة الثلاثة كمساراتها). */
export const NAV: ReadonlyArray<readonly [string, string, readonly Role[]]> = [
  ['home', 'الرئيسية', ['owner', 'support', 'finance']],
  ['subs', 'المشتركون', ['owner', 'support', 'finance']],
  ['analytics', 'التحليلات', ['owner', 'support', 'finance']],
  ['messages', 'رسائل المنصة', ['owner', 'support', 'finance']], // P4-U.3
  ['plans', 'الباقات', ['owner', 'support', 'finance']],
  ['settings', 'الإعدادات', ['owner', 'support', 'finance']],
  ['payments', 'المدفوعات', ['owner', 'finance']],
  ['legal', 'المستندات القانونية', ['owner', 'support', 'finance']],
  ['admins', 'المديرون', ['owner']],
  ['backups', 'النسخ الاحتياطي', ['owner']], // BK.4 (موافقة المالك الصريحة 2026-12-30)، لا يقابله شيء في القديمة
  ['audit', 'سجل التدقيق', ['owner', 'finance']],
];

/** هل لدور المدير أحد الأدوار؟ كـ can في القديمة. */
export const can = (admin: Admin | null, ...roles: Role[]): boolean => !!admin && roles.includes(admin.role);
/** الأقسام التي يراها المدير. */
export const navOf = (admin: Admin | null) => NAV.filter((n) => can(admin, ...n[2]));
