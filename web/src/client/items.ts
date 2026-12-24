// M3.3.0 (خطة M3.3، القرار 2): القطع كما يعرضها الجهاز ريثما تُرسل عملياتها. pullState (وrefresh() في core.js) يستبدل items بما في
// الخادم، فقطعة أُضيفت أثناء مزامنة جارية كانت تختفي حتى المزامنة التالية، وتغيير حالة أو وسم معلّق كان يُنسى في العرض. هنا تُعاد
// عمليات القطع التي ما زالت في الطابور على قائمة الخادم بالترتيب، بالتحديث المحلي نفسه الذي تطبّقه القديمة عند الإضافة إلى الطابور:
// item.add كما addItem (الباركود GD وأول ثمانية أحرف من المعرّف، وبلا رقم وسمة)، وitem.setstatus كما setSt، وitem.stamp كما stamp.
// ومنذ M3.4.0 (خطة M3.4، القرار 6): sale يحذف قطعه كما sell، وscrap.buy يضيف قطعة الكسر كما exBuy.
// ومنذ M3.5.0 (خطة M3.5، القرار 3): amanah.add يضيف قطعة الأمانة كما amAdd (باركود AM وآخر ستة أحرف من المعرّف)، وamanah.return
// يحذفها كما amRet. وwithQueuedAm يفعل ذلك بقائمة الأمانات (am) نفسها، مرتّبة بالاستحقاق كما amAdd، ومعها الزبون المحفوظ.
// ومنذ M3.5.2 (القرار 6): workorder.create ينقل قطعه إلى «عند الورشة» كما woCreate.
import type { Op } from './store.ts';

export type ItemRow = Record<string, unknown> & { id: string };
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});

export function withQueued(items: unknown, outbox: readonly Op[]): ItemRow[] {
  const out = (Array.isArray(items) ? items : []).filter((i): i is ItemRow => !!i && typeof (i as Obj).id === 'string');
  for (const op of outbox) {
    const p = obj(op.payload);
    if (op.type === 'item.add') {
      const it = obj(p.item ?? p), id = it.id;
      if (typeof id !== 'string' || out.some((i) => i.id === id)) continue;
      out.unshift({ status: 'جديد', note: '', ...it, id, stamp_no: null, barcode: (typeof it.barcode === 'string' && it.barcode) || 'GD' + id.slice(0, 8) });
    } else if (op.type === 'item.setstatus') {
      const i = out.find((x) => x.id === p.item_id);
      if (!i) continue;
      i.status = p.status; i.note = p.status === 'جديد' ? '' : String(p.note ?? '').trim();
    } else if (op.type === 'sale') { // M3.4.0 (خطة M3.4، القرار 6): القطع المباعة تخرج كما يحذفها sell من D.items
      const ids = Array.isArray(p.item_ids) ? p.item_ids : [p.item_id];
      for (let j = out.length - 1; j >= 0; j--) if (ids.includes(out[j]!.id)) out.splice(j, 1);
    } else if (op.type === 'scrap.buy') { // وقطعة الكسر المشتراة كما يضيفها exBuy
      const id = 'ks-' + op.op_id;
      if (out.some((i) => i.id === id)) continue;
      out.unshift({ id, name: 'كسر', w: p.w, k: p.k, origin: 'كسر', status: 'كسر', stamped: true, barcode: 'KS' + op.op_id.slice(0, 6), note: '', ver: 1 });
    } else if (op.type === 'amanah.add') {
      const id = p.item_id;
      if (typeof id !== 'string' || out.some((i) => i.id === id)) continue;
      out.unshift({ id, name: p.name, w: p.w, k: p.k, origin: 'غير محدد', status: 'أمانة', stamped: true, barcode: 'AM' + id.slice(-6), note: 'أمانة لدى الزبون ' + String(p.customer ?? ''), ver: 1 });
    } else if (op.type === 'amanah.return') {
      const j = out.findIndex((x) => x.id === p.item_id);
      if (j >= 0) out.splice(j, 1);
    } else if (op.type === 'workorder.create') { // M3.5.2: القطع المرسلة إلى الورشة كما woCreate (الحالة وحدها، والخادم يضع رقم الأمر في الملاحظة)
      const ids = Array.isArray(p.item_ids) ? p.item_ids : [];
      for (const i of out) if (ids.includes(i.id)) i.status = 'عند الورشة';
    } else if (op.type === 'item.stamp') {
      const i = out.find((x) => x.id === p.item_id);
      if (!i) continue;
      i.stamped = true; i.stamp_no = String(p.stamp_no ?? '').trim();
    }
  }
  return out;
}

export type AmRow = Record<string, unknown> & { item_id: string; due: string };
/** الأمانات كما يعرضها الجهاز ريثما تُرسل عملياتها: الجديدة كما يضيفها amAdd إلى D.am، والمسلَّمة تخرج كما amRet، والترتيب بالاستحقاق. */
export function withQueuedAm(am: unknown, outbox: readonly Op[]): AmRow[] {
  let out = (Array.isArray(am) ? am : []).filter((a): a is AmRow => !!a && typeof (a as Obj).item_id === 'string');
  for (const op of outbox) {
    const p = obj(op.payload);
    if (op.type === 'amanah.add' && typeof p.item_id === 'string' && !out.some((a) => a.item_id === p.item_id)) {
      // والزبون المحفوظ (cust_id) كما يرسله الخادم في /state، وليس في D.am بالقديمة، فلا تفقد المعلّقة ربطها (مراجعة المنسّق على #247)
      out.push({ item_id: p.item_id, customer: p.customer, phone: p.phone, reason: p.reason, due: String(p.due ?? ''), cust_id: typeof p.cust_id === 'string' ? p.cust_id : null, has_sig: !!p.signature, t: op.t });
      out.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));
    } else if (op.type === 'amanah.return') out = out.filter((a) => a.item_id !== p.item_id);
  }
  return out;
}
