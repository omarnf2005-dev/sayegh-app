// M3.4.1 (خطة M3.4، القرار 7): السلة في الذاكرة كما P_ في public/core.js: تبقى ما دام التبويب مفتوحاً، فالتنقّل بين الشاشات لا يفرغها،
// ولا تُحفظ في التخزين، فإعادة التحميل تفرغها كما في القديمة. وتُفرغ حين يتغيّر المتجر، فلا تنتقل قطع متجر إلى فاتورة متجر آخر.
import { useEffect, useState } from 'react';
import { type Cart, emptyCart } from './sale.ts';

let cur: Cart = emptyCart(), sid = '';
const subs = new Set<() => void>();

/** السلة الحالية لهذا المتجر، فارغة إن كانت لمتجر آخر. */
export function getCart(store: string): Cart {
  if (store !== sid) { sid = store; cur = emptyCart(); }
  return cur;
}
/** يستبدل السلة، فتُعاد قراءتها في كل شاشة تعرضها. */
export function setCart(store: string, c: Cart): void { sid = store; cur = c; subs.forEach((f) => f()); }

export function useCart(store: string): [Cart, (fn: (c: Cart) => Cart) => void] {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((n) => n + 1); subs.add(f); return () => { subs.delete(f); }; }, []);
  return [getCart(store), (fn) => setCart(store, fn(getCart(store)))];
}
