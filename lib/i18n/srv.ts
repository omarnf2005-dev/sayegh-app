// L.11 (docs/migration-plan.md «17. L»): srv(رمز، خانات) تبني رسالة الخادم العربية من lib/i18n/srv-ar.ts، النص نفسه الذي كانت الشيفرة
// تكتبه، وتحمل الرمز وخاناته. فئات الأخطاء (HttpErr وReject وغيرها) تأخذها بـ carry: `message` يبقى النص العربي كما كان، ويُضاف
// `key` و`vars` إلى الخطأ، ثم إلى جواب الخطأ (srvFields) وإلى نتيجة عملية المزامنة المرفوضة. ورسالة بلا رمز تبقى كما هي.
import { SRV, type SrvKey } from './srv-ar.ts';

export type { SrvKey };
export type SrvVars = Readonly<Record<string, string | number>>;

const fill = (s: string, vars?: SrvVars): string =>
  !vars ? s : s.replace(/\{(\w+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));

/** نص عربي يحمل رمزه. لا يُقارَن ولا يُخزَّن هكذا: يمرّ إلى منشئ خطأ أو إلى String(). */
export class SrvText extends String {
  readonly key: SrvKey;
  readonly vars?: SrvVars;
  constructor(key: SrvKey, vars?: SrvVars) { super(fill(SRV[key], vars)); this.key = key; if (vars) this.vars = vars; }
}

export const srv = (key: SrvKey, vars?: SrvVars): SrvText => new SrvText(key, vars);

/** من منشئ خطأ: ينسخ الرمز وخاناته إلى الخطأ إن كانت الرسالة SrvText. */
export function carry(err: Error, m: unknown): void {
  if (m instanceof SrvText) Object.assign(err, { key: m.key, ...(m.vars ? { vars: m.vars } : {}) });
}

/** لنتيجة رفض تُعاد ولا تُرمى (حراس الاشتراك والقدرات): message نص عربي كما كان، والرمز وخاناته خاصيتان غير معدودتين، فتبقى
 *  النتيجة كما كانت لمن يقارنها أو يرسلها JSON، ويقرؤهما srvFields حين تُرمى. */
export function keyedResult<T extends object>(o: T & { message: unknown }): T & { message: string } {
  const m = o.message;
  const r = Object.assign(o, { message: String(m) });
  if (m instanceof SrvText) {
    Object.defineProperty(r, 'key', { value: m.key, enumerable: false });
    if (m.vars) Object.defineProperty(r, 'vars', { value: m.vars, enumerable: false });
  }
  return r;
}

/** الحقول التي تُضاف إلى جواب خطأ أو نتيجة رفض: { key, vars } أو لا شيء. */
export const srvFields = (e: unknown): { key?: string; vars?: SrvVars } => {
  const x = e as { key?: unknown; vars?: SrvVars } | null;
  return x && typeof x.key === 'string' ? { key: x.key, ...(x.vars ? { vars: x.vars } : {}) } : {};
};
