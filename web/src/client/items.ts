// M3.3.0 (خطة M3.3، القرار 2): القطع كما يعرضها الجهاز ريثما تُرسل عملياتها. pullState (وrefresh() في core.js) يستبدل items بما في
// الخادم، فقطعة أُضيفت أثناء مزامنة جارية كانت تختفي حتى المزامنة التالية، وتغيير حالة أو وسم معلّق كان يُنسى في العرض. هنا تُعاد
// عمليات القطع التي ما زالت في الطابور على قائمة الخادم بالترتيب، بالتحديث المحلي نفسه الذي تطبّقه القديمة عند الإضافة إلى الطابور:
// item.add كما addItem (الباركود GD وأول ثمانية أحرف من المعرّف، وبلا رقم وسمة)، وitem.setstatus كما setSt، وitem.stamp كما stamp.
// ومنذ M3.4.0 (خطة M3.4، القرار 6): sale يحذف قطعه كما sell، وscrap.buy يضيف قطعة الكسر كما exBuy.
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
    } else if (op.type === 'item.stamp') {
      const i = out.find((x) => x.id === p.item_id);
      if (!i) continue;
      i.stamped = true; i.stamp_no = String(p.stamp_no ?? '').trim();
    }
  }
  return out;
}
