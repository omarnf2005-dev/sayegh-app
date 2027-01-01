// M3.2.0 (خطة M3.2): هيكل التطبيق على تصميم «الرئيسية وأسعار اليوم» المعتمد: الأقسام في قائمة جانبية على الحاسوب وشريط سفلي على الهاتف
// («المزيد» يفتح بقية الأقسام)، وترويسة باسم المتجر والفرع وسعر عيار 21 (رابط سعر اليوم منذ M3.2.1) ومؤشر الاتصال بعدد العمليات المعلّقة، والمستخدم ودوره والخروج.
// والدخول شرط: بلا جلسة يُفتح /login. والأقسام التي لم تُبنَ بعد روابط إلى الواجهة القديمة على /، فلا رابط ميت. والمزامنة في useSync.
// ومنذ M3.4b.1 «الرئيسية» إلى /، وكل قسم قديم إلى قسمه في القديمة (/#cu، وكان /#am حتى M3.5.1 و/#rp حتى M3.7.4، يفتحه boot.js لمن يراه دوره)، وشارة بعدد
// الأمانات المستحقة اليوم أو قبله على «الأمانات» (القرار 8 في خطة M3.4b، كما badge في mods1.js). ومنذ M3.5.1 «الأمانات» إلى /amanat.
// ومنذ P3-U.2 شريط حالة الاشتراك تحت الترويسة لكل الأدوار، ورسالة رفض الكتابة في القراءة فقط (SubBar.tsx). ومنذ P3-U.5 أزرار الكتابة
// معطّلة في القراءة فقط (WriteCtx)، والقسم والشاشة اللذان ليست ميزتهما في الباقة بشارة وملاحظة. ومنذ P3-U.6 حوار إعادة قبول الشروط (Reaccept.tsx)، ومنذ P4-U.2 جرس رسائل المنصة وشريطها (NoticeBar.tsx).
import { useEffect, useState, type ReactNode } from 'react';
import { applyLogout, hasFeature, mine, OP_FEATURE_MSG, ROLE, setSim, storeStatus, writeVerdict } from '../client/index.ts';
import { Button } from '../ui/Button.tsx';
import { Link } from '../ui/Link.tsx';
import { NetStatus } from '../ui/NetStatus.tsx';
import { navigate, useRoute } from './route.ts';
import { WriteCtx } from '../ui/write.ts';
import { changed, useStored } from './store-hook.ts';
import { useSync } from './useSync.ts';
import { dueAmanat } from './home.ts';
import { idleMs, pinHash } from './lock.ts';
import { useCur } from './currency.ts';
import { Refusal, SubBar } from './SubBar.tsx';
import { Reaccept } from './Reaccept.tsx';
import { Bell, NoticeBanner } from './NoticeBar.tsx';
import { t } from '../i18n/t.ts';
import { infoOf } from '../invoice/info.ts';
import { api } from './session.ts';

/** M3.2.5: قفل التطبيق كما lockScreen وunlockApp وbump في mods1.js: بعد خمس دقائق بلا نقر ولا كتابة ولا لمس، إن كان للجهاز رمز (pinh)
 * والجلسة قائمة، تغطّي الشاشةَ نافذةٌ تطلب الرمز. والقفل لا يُحفظ (كما القديمة: إعادة التحميل تفتحه)، فهو لراحة صاحب الجهاز لا للحماية. */
function Lock({ pinh }: { pinh: string }) {
  const [locked, setLocked] = useState(false), [pin, setPin] = useState(''), [bad, setBad] = useState(false);
  useEffect(() => {
    if (!pinh) { setLocked(false); return; }
    let t = setTimeout(() => setLocked(true), idleMs());
    const bump = () => { clearTimeout(t); t = setTimeout(() => setLocked(true), idleMs()); };
    const ev = ['click', 'keydown', 'touchstart'] as const;
    ev.forEach((e) => addEventListener(e, bump, { passive: true }));
    return () => { clearTimeout(t); ev.forEach((e) => removeEventListener(e, bump)); };
  }, [pinh]);
  if (!locked) return null;
  const open = () => { if (pinHash(pin) === pinh) { setLocked(false); setPin(''); setBad(false); } else { setPin(''); setBad(true); } };
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="lk_t" className="fixed inset-0 z-50 flex items-center justify-center bg-bg/95 p-4">
      <div className="flex w-full max-w-[320px] flex-col items-center gap-3 rounded-[14px] border border-line bg-card p-5 text-center">
        <p className="font-brand text-[36px] leading-none text-gold-ink">{t('brand')}</p>
        <p id="lk_t" className="text-muted">{t('lock.title')}</p>
        <input id="lkp" type="password" inputMode="numeric" autoComplete="off" autoFocus aria-label={t('lock.pin')} placeholder={t('lock.pin')} value={pin}
          onChange={(e) => setPin(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') open(); }}
          className="min-h-[46px] w-full rounded-ctl border border-line bg-bg px-3.5 text-center" />
        {bad ? <p role="alert" className="text-[13px] text-bad">{t('lock.bad')}</p> : null}
        <Button type="button" tone="primary" onClick={open} className="w-full">{t('lock.open')}</Button>
      </div>
    </div>
  );
}

type Section = { key: string; label: string; to?: string; old?: string; roles?: string[]; feature?: string };
/** الأقسام كما في التصميم. ما له to شاشة جديدة، والباقي في الواجهة القديمة حتى تُبنى شاشته. */
export const SECTIONS: Section[] = [
  { key: 'home', label: t('nav.home'), to: '/' },
  { key: 'sale', label: t('nav.sale'), to: '/sale' },
  { key: 'inv', label: t('nav.inv'), to: '/inventory' },
  { key: 'am', label: t('nav.am'), to: '/amanat', feature: 'amanat' },
  { key: 'cu', label: t('nav.cu'), to: '/customers', roles: ['owner', 'seller', 'manager'], feature: 'customers' }, // M3.9.0: كمجموعة «الزبائن» في NAV، والمحاسب بلا قسم (ومدير الفرع كالبائع، BM.7)
  { key: 'rp', label: t('nav.rp'), to: '/reports', roles: ['owner', 'accountant', 'manager'] }, // BM.7: ومدير الفرع تقارير فرعه // M3.7.4: والبائع بلا قسم كما القديمة (V.rp ليس في أقسامه)
  { key: 'an', label: t('nav.an'), to: '/analytics', roles: ['owner', 'accountant'], feature: 'analytics' }, // M3.7b.4: كمجموعة «التحليلات» في NAV، والبائع بلا قسم
  { key: 'admin', label: t('nav.admin'), to: '/settings' },
];
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const NAV = 'flex min-h-[44px] items-center gap-3 rounded-ctl px-3.5 font-bold no-underline';

const Badge = ({ n }: { n: number }) => (n ? <span aria-label={t('nav.due', { n })} className="ms-auto rounded-full bg-warn px-2 text-[12px] text-bg">{n}</span> : null);
/** P3-U.5: شارة القسم الذي ليست ميزته في الباقة. */
export const NOT_IN_PLAN = t('shell.not_in_plan');
const Locked = ({ on }: { on: boolean }) => (on ? <span data-locked-feature="true" className="ms-auto rounded-full border border-line px-2 text-[11px] text-muted">{NOT_IN_PLAN}</span> : null);
function Item({ s, active, badge = 0, locked = false, className = '' }: { s: Section; active: boolean; badge?: number; locked?: boolean; className?: string }) {
  const cls = NAV + ' ' + (active ? 'bg-gold text-[#1c1912] ' : 'text-ink ') + className;
  return s.to
    ? <Link to={s.to} className={cls} current={active}>{s.label}<Badge n={badge} /><Locked on={locked} /></Link>
    : <a href={s.old || '/'} className={cls}>{s.label}<Badge n={badge} /><Locked on={locked} /></a>;
}
/** P3-U.5: ميزة الشاشة بمسارها، كما ROUTE_FEATURES وOP_FEATURES في billing.ts. */
export const SCREEN_FEATURE: Record<string, string> = { '/amanat': 'amanat', '/customers': 'customers', '/analytics': 'analytics', '/workshop': 'workshop', '/suppliers': 'suppliers', '/api-keys': 'api' };
export const FEATURE_NOTE = t('shell.feature_note');
function FeatureNote({ owner }: { owner: boolean }) {
  return (
    <div id="feat_note" role="note" className="flex flex-wrap items-center gap-2 rounded-ctl border border-warn/50 bg-card p-3 text-[14px] text-warn">
      <span className="font-bold">{FEATURE_NOTE}</span>
      {owner ? <Link to="/subscription" className="font-bold">{t('shell.subscription')}</Link> : <span className="text-ink">{t('shell.contact_owner')}</span>}
    </div>
  );
}

// U4: شاشات بلا حركة: البيع والاستبدال والفواتير (الإرجاع والطباعة منها) وطباعة الملصقات ومسحها. نتيجة المسح والإضافة والإتمام فورية.
const STILL = new Set(['/sale', '/exchange', '/invoices', '/labels/print']);

export function AppShell({ section, children }: { section: string; children: ReactNode }) {
  const CUR = useCur();
  const s = useStored();
  const { online, syncing, sim, now } = useSync();
  const path = useRoute();
  const [more, setMore] = useState(false);
  useEffect(() => { if (!s.auth) navigate('/login', true); }, [s.auth]);
  if (!s.auth) return null;
  const auth = s.auth, pending = mine(s).length, st = (s.st || {}) as { name?: string };
  const prices = (s.prices || {}) as Record<string, number>, p21 = prices['21'];
  const br = (Array.isArray(s.br) ? s.br : []) as { id: string; name: string }[], myBr = br.find((b) => b.id === s.myBr);
  const due = dueAmanat(s).length, badge = (x: Section) => (x.key === 'am' ? due : 0);
  // P3-U.5: القراءة فقط تعطّل أزرار الكتابة في كل الشاشات (WriteCtx)، والميزة التي ليست في الباقة تعطّلها في شاشتها مع ملاحظة، والخادم الحكم
  const sub = storeStatus(localStorage, auth.store_id), ent = sub ? sub.ent : null, v = sub ? writeVerdict(ent, sub.now) : { ok: true as const };
  const feat = SCREEN_FEATURE[path], featOff = !!feat && !hasFeature(ent, feat);
  const why = !v.ok ? v.message : featOff ? OP_FEATURE_MSG : '';
  const locked = (x: Section) => !!x.feature && !hasFeature(ent, x.feature);
  const shown = SECTIONS.filter((x) => !x.roles || x.roles.includes(auth.user.role));
  const logout = () => {
    const n = mine(s).length;
    if (n && !confirm(t('shell.logout_confirm', { n }))) return;
    // L2: الخروج ينهي الجلسة في الخادم أيضاً، ما دام الاتصال قائماً. الرمز يُقرأ عند الطلب، قبل المسح؛ ودون اتصال يبقى الخروج على الجهاز كما كان
    void api('POST', '/auth/logout', {}).catch(() => { /* دون اتصال أو جلسة منتهية: الخروج على الجهاز وحده */ });
    applyLogout(localStorage); changed(); // H4: الخروج يمسح بيانات المتجر، والطابور يبقى
  };
  // M3.9.6: والضغط في المحاكاة يوقفها ثم يفحص ويزامن، كـ netClick في core.js
  const lg = infoOf(localStorage).logo, logo = lg.header ? lg.data : ''; // L.2: شعار المحل في رأس لوحة التحكم، إن أظهره المالك
  const net = <button type="button" onClick={() => { if (sim) setSim(false); else now(); }} title={sim ? t('shell.net_sim') : t('shell.net_check')} className="rounded-full">
    <NetStatus state={sim ? 'sim' : online ? (syncing || pending ? 'pending' : 'online') : 'offline'} pending={pending} />
  </button>;

  return (
    <div className="flex min-h-dvh">
      <Lock pinh={String(s.pinh || '')} />
      <nav aria-label={t('nav.sections')} className="hidden w-[220px] shrink-0 flex-col gap-1 border-e border-line bg-card px-3 py-[18px] md:flex">
        <p className="px-3.5 pb-3 font-brand text-[36px] leading-none text-gold-ink">{t('brand')}</p>
        {shown.map((x) => <Item key={x.key} s={x} active={x.key === section} badge={badge(x)} locked={locked(x)} />)}
        <div className="flex-1" />
        <div className="flex items-center gap-2.5 border-t border-line p-2.5">
          <div aria-hidden="true" className="flex size-9 items-center justify-center rounded-full bg-gold/20 font-extrabold text-gold-ink">{auth.user.name.slice(0, 1)}</div>
          <div className="flex-1"><div className="font-bold">{auth.user.name}</div><div className="text-[13px] text-muted">{ROLE[auth.user.role] ?? ''}</div></div>
          <button type="button" onClick={logout} className="text-[13px] text-gold-ink underline">{t('shell.logout')}</button>
        </div>
      </nav>
      <div className="flex min-w-0 flex-1 flex-col pb-[var(--nav-h)] md:pb-0">
        <header className="flex min-h-16 items-center gap-3.5 border-b border-line px-4 py-2 md:flex-wrap md:px-6">{/* U2 (م2): سطر واحد على الهاتف */}
          <p className="font-brand text-[30px] leading-none text-gold-ink md:hidden">{t('brand')}</p>
          {logo ? <img id="sh_logo" src={logo} alt={t('invinfo.25')} className="h-8 max-w-[120px] object-contain" /> : null}
          <div className="min-w-0 truncate"><b className="text-title">{st.name || ''}</b>{myBr ? <span className="text-[13px] text-muted"> · {myBr.name}</span> : null}</div>
          <div className="flex-1" />
          {p21 ? (
            <Link to="/prices" className="inline-flex items-center gap-2 rounded-full border border-line bg-card px-3.5 py-1 text-[14px] text-ink no-underline">
              <span className="text-muted">{t('shell.k21')}</span><b className="num">{fmt(p21)}</b><span className="text-muted max-md:hidden">{CUR}{t('shell.per_g')}</span>
            </Link>
          ) : null}
          <Bell sid={auth.store_id} />
          {net}
        </header>
        <SubBar sid={auth.store_id} role={auth.user.role} />
        <Refusal />
        <Reaccept sid={auth.store_id} role={auth.user.role} />
        <NoticeBanner sid={auth.store_id} />
        <main data-still={STILL.has(path) ? '' : undefined} className="m-enter flex flex-col gap-4 p-4 md:px-6 md:py-[22px]">{featOff ? <FeatureNote owner={auth.user.role === 'owner'} /> : null}<WriteCtx.Provider value={why}>{children}</WriteCtx.Provider></main>
      </div>
      <nav aria-label={t('nav.sections')} className="fixed inset-x-0 bottom-0 grid h-[var(--nav-h)] grid-cols-5 pb-[env(safe-area-inset-bottom)] items-center border-t border-line bg-card text-center text-[12px] font-bold md:hidden">
        <Link to="/" current={section === 'home'} className={'no-underline ' + (section === 'home' ? 'text-gold-ink' : 'text-muted')}>{t('nav.home')}</Link>
        <Link to="/inventory" current={section === 'inv'} className={'no-underline ' + (section === 'inv' ? 'text-gold-ink' : 'text-muted')}>{t('nav.inv')}</Link>
        <Link to="/sale" aria-label={t('nav.new_sale')} current={section === 'sale'} className="flex justify-center no-underline"><span className="-mt-6 flex size-[58px] items-center justify-center rounded-full bg-gold text-[30px] font-extrabold text-[#1c1912]">+</span></Link>
        <Link to="/amanat" current={section === 'am'} className={'relative no-underline ' + (section === 'am' ? 'text-gold-ink' : 'text-muted')}>{t('nav.am')}{due ? <span aria-label={t('nav.due', { n: due })} className="absolute -top-1 ms-1 rounded-full bg-warn px-1.5 text-[11px] text-bg">{due}</span> : null}</Link>
        <button type="button" aria-expanded={more} aria-controls="more" onClick={() => setMore(!more)} className="font-bold text-muted">{t('nav.more')}</button>
      </nav>
      {more ? (
        <div id="more" className="m-menu fixed inset-x-0 bottom-[var(--nav-h)] flex flex-col gap-1 border-t border-line bg-card p-3 md:hidden">
          {shown.map((x) => <Item key={x.key} s={x} active={x.key === section} badge={badge(x)} locked={locked(x)} />)}
          <button type="button" onClick={logout} className={NAV + ' text-bad'}>{t('shell.logout_as', { name: auth.user.name })}</button>
        </div>
      ) : null}
    </div>
  );
}
