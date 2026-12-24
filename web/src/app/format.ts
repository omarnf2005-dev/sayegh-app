// M3.2.1: تنسيق الأرقام والتواريخ كما f وdt وtm وisT في public/core.js، لتظهر القيم نفسها في الواجهتين.
export const f = (n: number): string => Math.round(n).toLocaleString('en-US');
export const dt = (t: number): string => new Date(t).toLocaleDateString('en-GB');
export const tm = (t: number): string => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
/** اليوم المحلي YYYY-MM-DD كما ymd في core.js. */
export const ymd = (t: number): string => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
export const isT = (t: number): boolean => ymd(t) === ymd(Date.now());
/** العيارات كما CAR وREQ في core.js. */
export const CAR = [9, 14, 18, 21, 22, 24];
export const REQ = [18, 21, 24];
