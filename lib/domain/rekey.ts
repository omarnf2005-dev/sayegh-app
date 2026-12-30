// P8a.4 (SEC-1، docs/migration-plan.md «14. FX ثم P8a»): يعيد تشفير كل نص v1: قائم بـ v2:<kid>: مرة عند الإقلاع (lib/api/boot.ts)،
// قبل أن يُقرأ: مفتاح IQWealth في stores.iqw_key، ومرجع الحساب في payment_methods.account_ref. ومنذ P8a.4 لا يقرأ dec وunseal إلا v2،
// فهذه المهمة وحدها تفكّ v1 (openV1 في prices.ts وpayments.ts). والكتابة مقارنة ثم وضع (WHERE العمود = النص القديم)، فلا تكتب فوق
// تغيير جاء بين القراءة والكتابة، وتشغيلها مرتين لا يغيّر شيئاً. والنص الذي لا يُفكّ (جذر آخر) يبقى كما هو ويُعدّ، ولا يُحذف.
import { clientOf } from '../db/client-of.ts';
import { withStoreTx } from '../db/store-lock.ts';
import { cross } from '../db/cross-store.ts';
import { withStore } from '../db/store-context.ts';
import * as prices from './prices.ts';
import * as payments from './payments.ts';

export async function rekeyV1(db?: any): Promise<{ stores: number; methods: number; unreadable: number }> {
  const out = { stores: 0, methods: 0, unreadable: 0 };
  const c = clientOf(db);
  for (const m of (await c.all("SELECT id, account_ref FROM payment_methods WHERE account_ref LIKE 'v1:%' ORDER BY id")) as any[]) {
    const plain = payments.openV1(m.account_ref);
    if (!plain) { out.unreadable++; continue; }
    const r = await c.run('UPDATE payment_methods SET account_ref=? WHERE id=? AND account_ref=?', [payments.seal(plain), m.id, m.account_ref]);
    if (Number(r.changes) === 1) out.methods++;
  }
  // قائمة المتاجر بالدالة العابرة نفسها التي تقرأ بها الأرشفة الخلفية (dhahab_stores_all)، ثم كل متجر في معاملته المقفلة بسياقه
  for (const { id } of (await cross(c, 'all', 'dhahab_stores_all', [], 'SELECT id FROM stores ORDER BY created_at, id', [])) as any[]) {
    // قراءة بسياق المتجر بلا قفل أولاً، فلا يُقفل في كل إقلاع إلا متجر بقي فيه نص v1
    const pre: any = await withStore(id, () => c.one('SELECT iqw_key FROM stores WHERE id=?', [id]));
    if (!pre || typeof pre.iqw_key !== 'string' || !pre.iqw_key.startsWith('v1:')) continue;
    await withStoreTx(db, id, null, async (t?: any) => {
      const s = await t.one('SELECT iqw_key FROM stores WHERE id=?', [id]);
      if (!s || typeof s.iqw_key !== 'string' || !s.iqw_key.startsWith('v1:')) return;
      const plain = prices.openV1(s.iqw_key);
      if (!plain) { out.unreadable++; return; }
      const r = await t.run('UPDATE stores SET iqw_key=? WHERE id=? AND iqw_key=?', [prices.enc(plain), id, s.iqw_key]);
      if (Number(r.changes) === 1) out.stores++;
    });
  }
  return out;
}
