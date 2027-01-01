// M3.1.1: ما يكتبه الدخول في التخزين المشترك، حرفياً كما finishLogin في public/core.js، لأن الواجهتين تعملان على التخزين نفسه:
// عمليات الطابور التي بلا متجر تأخذ متجر الجهاز (أو متجر الدخول)، والدخول إلى متجر آخر يمسح بيانات المتجر السابق (لا الطابور)،
// ثم sid وlastStore وlastUser وexpired وauth. فبعد الدخول بالواجهة الجديدة تفتح القديمة داخلةً.
import { type Auth, type Storage, update } from './store.ts';
import { t } from '../i18n/t.ts';
import { clearLight } from './pull.ts';

export type LoginResult = { token: string; user: Auth['user']; store_id: string; store_name?: string };
export type StoreChoice = { store_id: string; store_name: string; role?: string; created_at?: number | string };

/** بيانات المتجر التي يمسحها finishLogin عند الدخول إلى متجر آخر، بقيمها نفسها (يثبت التطابق اختبار في test-pg/client-compat). */
export const storeData = (): Record<string, unknown> => ({
  items: [], wages: {}, prices: {}, pt: 0, ptk: {}, orgs: [], am: [], cu: [], br: [], wa: [], ops: null, an: null, cst: null,
  ph: [], sl: [], invS: [], invL: [], au: [], auL: [], rej: [], cf: [], brSel: '',
});

export function applyLogin(storage: Storage, r: LoginResult): void {
  clearLight(storage); // H6: كل دخول يبدأ بلقطة كاملة
  update(storage, (s) => {
    s.outbox.forEach((o) => { if (!o.sid) o.sid = s.sid || r.store_id; });
    if (s.sid && s.sid !== r.store_id) Object.assign(s, storeData());
    s.sid = r.store_id;
    s.lastStore = r.store_name || s.lastStore;
    s.lastUser = r.user.name;
    s.expired = 0;
    s.auth = { token: r.token, user: r.user, store_id: r.store_id };
  });
}

/** أسماء الأدوار كما RL في core.js، ومعها مدير الفرع (BM.6). */
export const ROLE: Record<string, string> = { owner: t('role.owner'), seller: t('role.seller'), accountant: t('role.accountant'), manager: t('role.manager') };
