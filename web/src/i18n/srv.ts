// L.12.17 (docs/migration-plan.md «17. L»): رسالة الخادم بلغة الشاشة. الخادم يرسل `message` بالعربية ومعها رمزها `key` وخاناتها `vars`
// (lib/i18n/srv.ts). بالعربية تبقى `message` كما هي حرفاً بحرف؛ وبالكردية نص الرمز في srv-ckb.ts بخاناته، والخانة التي قيمتها قيمة
// مخزّنة معروفة (حالة القطعة مثلاً) تظهر بتسميتها (vlabel). ورسالة بلا رمز، أو رمز بلا نص كردي، تبقى العربية كما وصلت.
import { srvLocal } from './lang.ts';
import { vlabel } from './values.ts';

export type SrvVars = Readonly<Record<string, string | number>>;

export function srvText(message: string, key?: unknown, vars?: unknown): string {
  const tpl = typeof key === 'string' ? srvLocal(key) : undefined;
  if (tpl === undefined) return message;
  const v = (vars && typeof vars === 'object' ? vars : {}) as SrvVars;
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(v, k) ? vlabel(v[k]) : m));
}
