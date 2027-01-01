// INV.1 (docs/migration-plan.md «12. INV»، أجوبة المالك 2026-12-29): «معلومات الفاتورة» لكل متجر. GET /invoice-info لكل الأدوار، لأن
// كل من يطبع فاتورة يحتاجها: النصوص وإظهارها وختم المحل ومفتاح إقليم كوردستان. والإعداد خارج /state لأن شكل store فيها ثابت في test8.js،
// كإعداد الملصقات. والكتابة بالعملية invoice_info.set في lib/domain/ops.ts للمالك وحده، من الطابور ودون اتصال.
import { clientOf } from '../../db/client-of.ts';

const SHOW = ['address', 'phone', 'license', 'tax_no', 'policy', 'stamp'];
const jp = (x?: any) => { try { return JSON.parse(x) || {}; } catch { return {}; } };

function register(R?: any, { db }: any = {}) {
  // @ts-expect-error TS6133: q وb غير مستعملين في المعالج
  R('GET', '/invoice-info', async (q?: any, b?: any, a?: any) => {
    const s: any = await clientOf(db).one('SELECT inv_address,inv_phone,inv_license,inv_tax_no,inv_policy,inv_stamp,inv_show,inv_kurdistan,inv_qr,logo_ver,logo_docs,logo_header,logo_grey FROM stores WHERE id=?', [a.store_id]);
    const was = jp(s.inv_show), show: Record<string, boolean> = {};
    for (const k of SHOW) show[k] = !!was[k];
    return { address: s.inv_address, phone: s.inv_phone, license: s.inv_license, tax_no: s.inv_tax_no, policy: s.inv_policy, stamp: s.inv_stamp, show, kurdistan: !!s.inv_kurdistan, qr: !!s.inv_qr,
      logo: { ver: s.logo_ver, docs: !!s.logo_docs, header: !!s.logo_header, grey: !!s.logo_grey } }; // L.1: البصمة والمفاتيح، والصورة في /store-logo
  });
}

export { register };
