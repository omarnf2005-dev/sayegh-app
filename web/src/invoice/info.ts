// INV.5 (docs/migration-plan.md «12. INV»، أجوبة المالك 1 إلى 4 و8 و22 و25، 2026-12-29): «معلومات الفاتورة» على الجهاز، بلا React.
// تُحفظ في مفتاح مستقل dhahab_invinfo_v1 كإعداد الملصقات، لا في dhahab_client_v1، فلا يمسّ توافق التخزين. يكتبها pullInvoiceInfo من
// GET /invoice-info لمتجر الجلسة، وتُضاف فوقها عمليات invoice_info.set التي لم تُرسل بعد، فيظهر ما حفظه الجهاز دون اتصال وتطبع به
// الفاتورة. والفحص قبل الطابور برسائل الخادم (lib/domain/ops.ts) حرفياً، والخادم الحكم.
import type { Api, Op, State, Storage } from '../client/index.ts';
import { load } from '../client/index.ts';
import { t } from '../i18n/t.ts';
import { it, invLangOf, type InvLang } from './lang.ts';

export const IKEY = 'dhahab_invinfo_v1';
export type ShowKey = 'address' | 'phone' | 'license' | 'tax_no' | 'policy' | 'stamp';
export type Info = { address: string; phone: string; license: string; tax_no: string; policy: string; stamp: string; show: Record<ShowKey, boolean>; kurdistan: boolean; qr: boolean };
export const SHOW_KEYS: ShowKey[] = ['address', 'phone', 'license', 'tax_no', 'policy', 'stamp'];
/** [المفتاح، التسمية كما في الخادم، أقصى طول]. */
export const TEXTS: [Exclude<ShowKey, 'stamp'>, string, number][] = [['address', t('info.address'), 200], ['phone', t('info.phone'), 30], ['license', t('info.license'), 60], ['tax_no', t('info.tax_no'), 60], ['policy', t('info.policy'), 200]];
export const STAMP_MAX = 400000, STAMP_SIDE = 400;
const NONE: Record<ShowKey, boolean> = { address: false, phone: false, license: false, tax_no: false, policy: false, stamp: false };
export const DEFAULT: Info = { address: '', phone: '', license: '', tax_no: '', policy: '', stamp: '', show: NONE, kurdistan: false, qr: true }; // qr (0025): يظهر ما لم يُخفه المالك
const STAMP_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/, MARKUP = /<\s*[a-zA-Z!/?]/, CONTROL = /[\u0000-\u001f\u007f]/; // eslint-disable-line no-control-regex
const PHONE_RE = /^\+?[0-9][0-9 -]{4,29}$/;

const sidOf = (s: State) => (s.auth ? s.auth.store_id : '');
function stored(storage: Storage, sid: string): Info | null {
  try {
    const x = JSON.parse(storage.getItem(IKEY) || 'null') as { sid: string; info: Info } | null;
    return x && x.sid === sid && x.info && x.info.show ? x.info : null;
  } catch { return null; }
}

/** ما يرفضه invoice_info.set لهذه الحمولة، برسالة الخادم، وإلا null. */
export function infoProblem(p: Partial<Info>): string | null {
  for (const [k, label, max] of TEXTS) {
    const v = p[k];
    if (v === undefined) continue;
    const s = v.trim();
    if (s.length > max) return t('info.max', { label, max });
    if (MARKUP.test(s)) return t('info.markup', { label });
    if (CONTROL.test(s)) return t('info.control', { label });
    if (k === 'phone' && s && !PHONE_RE.test(s)) return t('info.phone_bad');
  }
  if (p.stamp !== undefined && p.stamp && (p.stamp.length > STAMP_MAX || !STAMP_RE.test(p.stamp))) return t('info.stamp_bad');
  return null;
}

/** حمولة صالحة كما يقبلها الخادم فوق ما قُرئ (ما لا يُرسل يبقى). */
function apply(base: Info, p: Record<string, unknown>): Info {
  if (infoProblem(p as Partial<Info>)) return base;
  const out: Info = { ...base, show: { ...base.show } };
  for (const [k] of TEXTS) if (typeof p[k] === 'string') out[k] = (p[k] as string).trim();
  if (typeof p.stamp === 'string') out.stamp = p.stamp;
  if (p.show && typeof p.show === 'object') for (const k of SHOW_KEYS) { const v = (p.show as Record<string, unknown>)[k]; if (typeof v === 'boolean') out.show[k] = v; }
  if (typeof p.kurdistan === 'boolean') out.kurdistan = p.kurdistan;
  if (typeof p.qr === 'boolean') out.qr = p.qr;
  return out;
}

/** هل قرأ هذا الجهاز معلومات الفاتورة لمتجر الجلسة مرة على الأقل. */
export const infoRead = (storage: Storage): boolean => { const s = load(storage); return !!s.auth && !!stored(storage, sidOf(s)); };

/** معلومات الفاتورة لمتجر الجلسة: ما قُرئ (أو الافتراضي)، وفوقه عمليات الطابور لهذا المتجر بترتيبها. */
export function infoOf(storage: Storage): Info {
  const s = load(storage), sid = sidOf(s);
  const got = stored(storage, sid);
  let info: Info = got ? { ...got, qr: got.qr !== false } : DEFAULT; // ما حُفظ قبل 0025 بلا qr: يظهر
  for (const op of s.outbox as Op[]) {
    if (op.sid && op.sid !== sid) continue;
    if (op.type === 'invoice_info.set') info = apply(info, (op.payload || {}) as Record<string, unknown>);
  }
  return info;
}

/** ما يُطبع في رأس الفاتورة وذيلها: المكتوب والمُظهر وحده، بلغة الفاتورة (L.13.1). */
export function printed(info: Info, l: InvLang = invLangOf(info)): { lines: string[]; policy: string; stamp: string } {
  const lines: string[] = [];
  if (info.show.address && info.address) lines.push(info.address);
  if (info.show.phone && info.phone) lines.push(it(l, 'info.p_phone', { v: info.phone }));
  if (info.show.license && info.license) lines.push(it(l, 'info.p_license', { v: info.license }));
  if (info.show.tax_no && info.tax_no) lines.push(it(l, 'info.p_tax', { v: info.tax_no }));
  return { lines, policy: info.show.policy ? info.policy : '', stamp: info.show.stamp ? info.stamp : '' };
}

/** يقرأ GET /invoice-info لمتجر الجلسة ويحفظه، ولا يكتب شيئاً إن تغيّر المتجر أثناء القراءة. */
export async function pullInvoiceInfo(storage: Storage, api: Api): Promise<void> {
  const sid = sidOf(load(storage));
  if (!sid) return;
  const r = await api('GET', '/invoice-info');
  const info = apply(DEFAULT, (r.body || {}) as Record<string, unknown>);
  if (sidOf(load(storage)) !== sid) return;
  storage.setItem(IKEY, JSON.stringify({ sid, info }));
}
