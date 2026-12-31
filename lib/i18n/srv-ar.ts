// L.11 (docs/migration-plan.md «17. L»): قاموس رسائل الخادم التي تصل إلى الشاشة، رمز ثابت → النص العربي حرفاً بحرف كما كانت
// الشيفرة تكتبه، بخانات {name} كقاموس الواجهة. والنص العربي يبقى في `message` كما هو، ويُضاف الرمز وخاناته (lib/i18n/srv.ts)
// فتعرض الواجهة بلغة أخرى نص الرمز في قاموسها. والحارس test-pg/srv-i18n.test.js: كل رمز مستعمل، وكل استعمال برمز موجود.
export const SRV = {
  // lib/api/router.ts و lib/api/maintenance.ts
  'http.not_found': 'غير موجود',
  'http.too_big': 'الطلب كبير',
  'http.internal': 'خطأ داخلي',
  'http.maintenance': 'الخادم في صيانة قصيرة. أعد المحاولة بعد دقيقة.',
  'http.rate': 'محاولات كثيرة، انتظر قليلاً',
  'http.reaccept': 'نُشرت شروط جديدة تنتظر موافقتك — راجعها ووافق عليها لمتابعة التعديل. البيع والمزامنة مستمرّان',
} as const;
export type SrvKey = keyof typeof SRV;
