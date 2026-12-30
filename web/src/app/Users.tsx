// M3.2.6 (خطة M3.2): المستخدمون، بسلوك V.us وloadUs وaddUs وtogUs وresetPw وtotpReset في public/core.js وmods1.js، للمالك وحده كما
// القديمة والخادم: القائمة (الاسم والدور، والمعطَّل، والتحقق الثنائي) بصفحات من 500 و«عرض المزيد» (x-next-cursor)، وإضافة بائع أو
// محاسب، وتعطيل غير نفسه وتفعيله، وإعادة تعيين كلمة المرور، وإعادة ضبط التحقق الثنائي بتأكيد. وكلها طلبات مباشرة لا تعمل دون اتصال
// كما القديمة. والقديمة تسأل عن كلمة المرور الجديدة بنافذة prompt، والجديدة بحقل في صف المستخدم، وتتحقّق من الاسم وطول كلمة المرور
// قبل الإضافة لأن رفض الخادم عام.
// BM.6 (موافقة المالك الصريحة 2026-12-29، خطة BM): «مدير فرع» في الإضافة مع فرع مفعّل من فروع المتجر المقروءة (الرئيسي إن لم تُقرأ)،
// والفرع بجانب الدور حين للمتجر أكثر من فرع، و«تغيير الاسم» للمالك بتأكيد يذكر الاسمين، وتغيير اسمه هو يكتب الاسم الجديد في جلسة الجهاز.
// BM.7: ومدير الفرع يرى مستخدمي فرعه (الخادم يصفّيهم)، ويضيف بائعاً في فرعه وحده، وأزرار الصف لبائعي فرعه وحدهم، بلا «تغيير الاسم».
import { useEffect, useState, type FormEvent } from 'react';
import { ROLE, update } from '../client/index.ts';
import { Alert } from '../ui/Alert.tsx';
import { Button } from '../ui/Button.tsx';
import { Field } from '../ui/Field.tsx';
import { Link } from '../ui/Link.tsx';
import { PasswordField } from '../ui/PasswordField.tsx';
import { AppShell } from './AppShell.tsx';
import { api, msg } from './session.ts';
import { branchOnly, branches, brName } from './branches.ts';
import { changed, useStored } from './store-hook.ts';

type U = { id: string; name: string; role: string; active: number | boolean; branch_id?: string; totp_on?: number | boolean };
type Note = { bad: boolean; text: string } | null;
const BOX = 'flex flex-col gap-3 rounded-[14px] border border-line bg-card p-4';
const TAG = 'rounded-full border border-line px-2 text-[12px]';

export function Users() {
  const s = useStored();
  const owner = s.auth?.user.role === 'owner', mgr = s.auth?.user.role === 'manager', me = s.auth?.user.name, myBr = String(s.myBr || 'main');
  const [list, setList] = useState<U[] | null>(null), [next, setNext] = useState<string | null>(null), [loadErr, setLoadErr] = useState(false);
  const [note, setNote] = useState<Note>(null), [busy, setBusy] = useState(false);
  const [name, setName] = useState(''), [role, setRole] = useState('seller'), [pw, setPw] = useState('');
  const [resetFor, setResetFor] = useState<string | null>(null), [newPw, setNewPw] = useState('');
  const [renameFor, setRenameFor] = useState<string | null>(null), [newName, setNewName] = useState('');
  const brs = branches(s), live = brs.filter((b) => b.active), [br, setBr] = useState('main');
  const brLabel = (id?: string) => (brs.length ? brName(s, id || 'main') : 'الفرع الرئيسي');

  async function load(after?: string) {
    try {
      const { body, next: n } = await api('GET', after ? '/users?after=' + encodeURIComponent(after) : '/users');
      const rows = (Array.isArray(body.users) ? body.users : []) as U[];
      setList((l) => (after && l ? l.concat(rows) : rows)); setNext(n || null); setLoadErr(false);
    } catch { setLoadErr(true); }
  }
  useEffect(() => { if (owner || mgr) void load(); }, [owner, mgr]);

  async function run(fn: () => Promise<string>, reload = true) {
    setBusy(true); setNote(null);
    try { const ok = await fn(); setNote({ bad: false, text: ok }); if (reload) await load(); } catch (x) { setNote({ bad: true, text: msg(x) }); } finally { setBusy(false); }
  }
  const add = (e: FormEvent) => { e.preventDefault();
    // قبل الطلب، لأن رفض الخادم عام («بيانات المستخدم غير صالحة»)
    if (!name.trim()) { setNote({ bad: true, text: 'اكتب اسم المستخدم' }); return; }
    if (pw.length < 8) { setNote({ bad: true, text: 'كلمة المرور 8 أحرف على الأقل' }); return; }
    void run(async () => {
    await api('POST', '/users', { name: name.trim(), role, password: pw, branch_id: mgr ? myBr : br });
    setName(''); setPw(''); return 'تمت الإضافة';
  }); };
  const toggle = (u: U) => void run(async () => { await api('POST', '/users/update', { id: u.id, active: !u.active }); return !u.active ? 'تم التفعيل' : 'تم التعطيل — انقطعت جلساته فوراً'; });
  const resetPw = (e: FormEvent, u: U) => { e.preventDefault();
    if (newPw.length < 8) { setNote({ bad: true, text: 'كلمة المرور الجديدة 8 أحرف على الأقل' }); return; }
    void run(async () => { await api('POST', '/users/update', { id: u.id, password: newPw }); setResetFor(null); setNewPw(''); return 'تمت إعادة تعيين كلمة المرور'; }, false);
  };
  const rename = (e: FormEvent, u: U) => { e.preventDefault();
    const nn = newName.trim();
    if (!nn) { setNote({ bad: true, text: 'اكتب اسم المستخدم' }); return; }
    if (nn !== u.name && !confirm('سيدخل ' + u.name + ' من الآن باسم ' + nn + '، وتبقى العمليات القديمة باسمه الأول.')) return;
    void run(async () => {
      await api('POST', '/users/update', { id: u.id, name: nn });
      // اسمه هو: الجلسة المحفوظة تحمل الاسم، والطلبات بعدها تُقرأ بالمعرّف
      if (u.name === me) { update(localStorage, (x) => { if (x.auth) x.auth.user.name = nn; x.lastUser = nn; }); changed(); }
      setRenameFor(null); setNewName(''); return 'تغيّر الاسم. يدخل من الآن باسم ' + nn + '.';
    });
  };
  const totpReset = (u: U) => {
    if (!confirm('إعادة ضبط التحقق الثنائي لهذا المستخدم؟ سيدخل بكلمة المرور فقط حتى يعيد التفعيل.')) return;
    void run(async () => { await api('POST', '/users/update', { id: u.id, totp_reset: true }); return 'أُعيد الضبط'; });
  };

  const head = <><p><Link to="/settings">الإدارة</Link></p><h1 className="text-screen font-extrabold">المستخدمون</h1>{mgr ? <p className="text-[13px] text-muted">{branchOnly(s)}</p> : null}</>;
  if (!owner && !mgr) return <AppShell section="admin">{head}<p className="text-muted">المالك ومدير الفرع وحدهما يديران المستخدمين.</p></AppShell>;
  const acts = (u: U) => owner || u.role === 'seller'; // مدير الفرع: بائعو فرعه وحدهم
  return (
    <AppShell section="admin">
      {head}
      {note ? <Alert tone={note.bad ? 'bad' : 'ok'}>{note.text}</Alert> : null}
      <section aria-label="قائمة المستخدمين" className={BOX}>
        {loadErr ? <p className="text-muted">تعذّر التحميل (أوفلاين)</p> : list === null ? <p className="text-muted">جارٍ التحميل…</p> : (
          <ul className="flex flex-col">
            {list.map((u) => (
              <li key={u.id} className="flex flex-col gap-2 border-b border-line py-2.5 last:border-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-1.5"><b>{u.name}</b><span className={TAG}>{(ROLE[u.role] ?? u.role) + (u.role === 'owner' || (u.role !== 'manager' && brs.length < 2) ? '' : ' · ' + brLabel(u.branch_id))}</span>
                    {u.active ? null : <span className={TAG + ' border-bad text-bad'}>معطَّل</span>}{u.totp_on ? <span className={TAG}>2FA</span> : null}</span>
                  {acts(u) ? <span className="flex flex-wrap gap-1.5">
                    {u.totp_on ? <Button type="button" disabled={busy} onClick={() => totpReset(u)}>إعادة ضبط 2FA</Button> : null}
                    {owner ? <Button type="button" disabled={busy} onClick={() => { setRenameFor(renameFor === u.id ? null : u.id); setNewName(u.name); }}>تغيير الاسم</Button> : null}
                    <Button type="button" disabled={busy} onClick={() => { setResetFor(resetFor === u.id ? null : u.id); setNewPw(''); }}>إعادة كلمة المرور</Button>
                    {u.name !== me ? <Button type="button" disabled={busy} onClick={() => toggle(u)}>{u.active ? 'تعطيل' : 'تفعيل'}</Button> : null}
                  </span> : null}
                </div>
                {owner && renameFor === u.id ? (
                  <form noValidate onSubmit={(e) => rename(e, u)} className="flex flex-wrap items-end gap-2">
                    <Field id={'rn_' + u.id} label="الاسم الجديد" autoComplete="off" value={newName} onChange={(e) => setNewName(e.target.value)} />
                    <Button type="submit" tone="primary" disabled={busy}>حفظ الاسم</Button>
                  </form>
                ) : null}
                {resetFor === u.id ? (
                  <form noValidate onSubmit={(e) => resetPw(e, u)} className="flex flex-wrap items-end gap-2">
                    <PasswordField id={'rp_' + u.id} label={'كلمة المرور الجديدة لـ ' + u.name + ' (8 أحرف على الأقل)'} autoComplete="new-password" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
                    <Button type="submit" tone="primary" disabled={busy}>حفظ</Button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {next ? <Button type="button" className="self-start" onClick={() => void load(next)}>عرض المزيد</Button> : null}
      </section>
      <form noValidate onSubmit={add} className={BOX} aria-labelledby="h_add">
        <h2 id="h_add" className="text-title font-bold">إضافة مستخدم</h2>
        <div className="grid gap-3 md:grid-cols-4">
          <Field id="un" label="الاسم" value={name} onChange={(e) => setName(e.target.value)} />
          <div className="flex flex-col gap-1">
            <label htmlFor="ur" className="text-[13px] text-muted">الدور</label>
            <select id="ur" value={role} onChange={(e) => setRole(e.target.value)} className="min-h-[46px] rounded-ctl border border-line bg-bg px-3">
              <option value="seller">بائع</option>{owner ? <><option value="accountant">محاسب</option><option value="manager">مدير فرع</option></> : null}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="ub" className="text-[13px] text-muted">{role === 'manager' ? 'فرع المدير' : 'الفرع'}</label>
            <select id="ub" value={mgr ? myBr : br} disabled={mgr} onChange={(e) => setBr(e.target.value)} className="min-h-[46px] rounded-ctl border border-line bg-bg px-3">
              {mgr ? <option value={myBr}>{brLabel(myBr)}</option> : live.length ? live.map((b) => <option key={b.id} value={b.id}>{b.name}</option>) : <option value="main">الفرع الرئيسي</option>}
            </select>
          </div>
          <PasswordField id="up" label="كلمة المرور (8+)" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        </div>
        <Button type="submit" tone="primary" className="self-start" disabled={busy}>إضافة</Button>
        <p className="text-[13px] text-muted">{mgr ? 'يتطلب اتصالاً بالإنترنت. تضيف بائعين في فرعك، وتعطّلهم وتعيد كلمات مرورهم.' : 'يتطلب اتصالاً بالإنترنت. البائع لا يرى الخزينة ولا يعدّل الأسعار، والمحاسب يقرأ التقارير فقط، ومدير الفرع يدير بائعي فرعه ويرى تقاريره.'}</p>
      </form>
    </AppShell>
  );
}
