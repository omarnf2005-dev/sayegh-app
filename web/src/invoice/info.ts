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
/** L.1/L.2: شعار المحل. ver بصمته في الخادم ('' بلا شعار)، وdata الصورة نفسها data: URL كما جُلبت من /store-logo (تُحفظ هنا لتُطبع دون اتصال). */
export type Logo = { ver: string; docs: boolean; header: boolean; grey: boolean; data: string };
export type Info = { address: string; phone: string; license: string; tax_no: string; policy: string; stamp: string; show: Record<ShowKey, boolean>; kurdistan: boolean; qr: boolean; logo: Logo };
export const SHOW_KEYS: ShowKey[] = ['address', 'phone', 'license', 'tax_no', 'policy', 'stamp'];
/** [المفتاح، التسمية كما في الخادم، أقصى طول]. */
export const TEXTS: [Exclude<ShowKey, 'stamp'>, string, number][] = [['address', t('info.address'), 200], ['phone', t('info.phone'), 30], ['license', t('info.license'), 60], ['tax_no', t('info.tax_no'), 60], ['policy', t('info.policy'), 200]];
export const STAMP_MAX = 400000, STAMP_SIDE = 400;
const NONE: Record<ShowKey, boolean> = { address: false, phone: false, license: false, tax_no: false, policy: false, stamp: false };
export const NO_LOGO: Logo = { ver: '', docs: true, header: true, grey: false, data: '' };
export const DEFAULT: Info = { address: '', phone: '', license: '', tax_no: '', policy: '', stamp: '', show: NONE, kurdistan: false, qr: true, logo: NO_LOGO }; // qr (0025): يظهر ما لم يُخفه المالك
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
  // L.1: من الخادم logo {ver, docs, header, grey}، ومن عملية الطابور logo_docs وlogo_header وlogo_grey؛ والصورة تبقى ما دامت البصمة نفسها
  const lg: Logo = { ...NO_LOGO, ...(base.logo || {}) }, sv = p.logo as Record<string, unknown> | undefined;
  if (sv && typeof sv === 'object') {
    if (typeof sv.ver === 'string' && sv.ver !== lg.ver) { lg.ver = sv.ver; lg.data = ''; }
    for (const k of ['docs', 'header', 'grey'] as const) if (typeof sv[k] === 'boolean') lg[k] = sv[k] as boolean;
  }
  for (const k of ['docs', 'header', 'grey'] as const) if (typeof p['logo_' + k] === 'boolean') lg[k] = p['logo_' + k] as boolean;
  out.logo = lg;
  return out;
}

/** هل قرأ هذا الجهاز معلومات الفاتورة لمتجر الجلسة مرة على الأقل. */
export const infoRead = (storage: Storage): boolean => { const s = load(storage); return !!s.auth && !!stored(storage, sidOf(s)); };

/** معلومات الفاتورة لمتجر الجلسة: ما قُرئ (أو الافتراضي)، وفوقه عمليات الطابور لهذا المتجر بترتيبها. */
export function infoOf(storage: Storage): Info {
  const s = load(storage), sid = sidOf(s);
  const got = stored(storage, sid);
  let info: Info = got ? { ...got, qr: got.qr !== false, logo: { ...NO_LOGO, ...(got.logo || {}) } } : DEFAULT; // ما حُفظ قبل 0025 بلا qr: يظهر؛ وقبل L.2 بلا شعار
  for (const op of s.outbox as Op[]) {
    if (op.sid && op.sid !== sid) continue;
    if (op.type === 'invoice_info.set') info = apply(info, (op.payload || {}) as Record<string, unknown>);
  }
  return info;
}

/** ما يُطبع في رأس الفاتورة وذيلها: المكتوب والمُظهر وحده، بلغة الفاتورة (L.13.1). */
export function printed(info: Info, l: InvLang = invLangOf(info)): { lines: string[]; policy: string; stamp: string; logo: string; grey: boolean } {
  const lines: string[] = [];
  if (info.show.address && info.address) lines.push(info.address);
  if (info.show.phone && info.phone) lines.push(it(l, 'info.p_phone', { v: info.phone }));
  if (info.show.license && info.license) lines.push(it(l, 'info.p_license', { v: info.license }));
  if (info.show.tax_no && info.tax_no) lines.push(it(l, 'info.p_tax', { v: info.tax_no }));
  const lg = info.logo || NO_LOGO; // L.2: الشعار حين يُظهره المالك في المستندات، وطباعته رمادية للطابعات الحرارية
  return { lines, policy: info.show.policy ? info.policy : '', stamp: info.show.stamp ? info.stamp : '', logo: lg.docs ? lg.data : '', grey: lg.grey };
}

/** يقرأ GET /invoice-info لمتجر الجلسة ويحفظه، ولا يكتب شيئاً إن تغيّر المتجر أثناء القراءة. */
/** صورة الشعار بنسختها ver من GET /store-logo، data: URL. النوع من الخادم وحده، وغير الصورة يُرفض. */
export async function fetchLogo(ver: string, token: string): Promise<string> {
  const r = await fetch('/store-logo?v=' + encodeURIComponent(ver), { headers: token ? { authorization: 'Bearer ' + token } : {} });
  const type = r.headers.get('content-type') || '';
  if (!r.ok || !/^image\/(png|jpeg|webp)$/.test(type)) throw new Error('logo');
  const b = new Uint8Array(await r.arrayBuffer());
  let bin = '';
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return 'data:' + type + ';base64,' + btoa(bin);
}

export async function pullInvoiceInfo(storage: Storage, api: Api, getLogo: (ver: string, token: string) => Promise<string> = fetchLogo): Promise<void> {
  const sid = sidOf(load(storage));
  if (!sid) return;
  const r = await api('GET', '/invoice-info');
  const info = apply(DEFAULT, (r.body || {}) as Record<string, unknown>);
  // L.2: الصورة من /store-logo حين تغيّرت البصمة أو لم تُجلب بعد، وإلا ما حُفظ. وفشل جلبها يبقيها فارغة فتُجلب في المزامنة التالية.
  const prev = stored(storage, sid);
  if (prev && prev.logo && prev.logo.ver === info.logo.ver) info.logo = { ...info.logo, data: prev.logo.data || '' };
  if (info.logo.ver && !info.logo.data) { try { info.logo = { ...info.logo, data: await getLogo(info.logo.ver, load(storage).auth?.token || '') }; } catch { /* يُعاد في المزامنة التالية */ } }
  if (sidOf(load(storage)) !== sid) return;
  storage.setItem(IKEY, JSON.stringify({ sid, info }));
}
