// M3.4.4 (خطة M3.4): الفواتير كما allInv وivl في public/core.js: المحلية (invL) ثم المؤكَّدة (invS)، والتصفية بالنوع واليوم المحلي، والبحث
// في الرقم وأسماء القطع والبائع (نص واحد بلا فواصل، كما القديمة)، والأحدث أولاً، وأول 150.
import type { State } from '../client/index.ts';
import { ymd } from './format.ts';
import type { Invoice } from './Receipt.tsx';

export const SHOWN = 150;
export type InvFilter = { q: string; t: '' | 'sale' | 'scrap'; d: string };

export const allInvoices = (s: State): Invoice[] =>
  [...(Array.isArray(s.invL) ? s.invL : []), ...(Array.isArray(s.invS) ? s.invS : [])] as unknown as Invoice[];

const text = (x: Invoice) => (x.no || '') + (Array.isArray(x.lines) ? x.lines : []).map((l) => l.item.name).join(' ') + x.by;

export function filterInvoices(all: Invoice[], f: InvFilter): Invoice[] {
  return all
    .filter((x) => (!f.t || x.type === f.t) && (!f.d || ymd(x.t) === f.d) && (!f.q || text(x).includes(f.q)))
    .sort((a, b) => b.t - a.t)
    .slice(0, SHOWN);
}
