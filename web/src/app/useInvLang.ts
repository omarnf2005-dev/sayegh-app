// L.13.1: لغة الفاتورة في الشاشة: من إعداد المتجر، ويُحمَّل القاموس الكردي وخطه حين يُشغَّل المربع ثم يُعاد الرسم (web/src/invoice/lang.ts).
import { useEffect, useState } from 'react';
import { invLangOf, loadInvCkb, type InvLang } from '../invoice/lang.ts';

export function useInvLang(info: { kurdistan: boolean }): InvLang {
  const [, bump] = useState(0);
  useEffect(() => {
    let live = true;
    if (info.kurdistan) void loadInvCkb(document).then(() => { if (live) bump((n) => n + 1); });
    return () => { live = false; };
  }, [info.kurdistan]);
  return invLangOf(info);
}
