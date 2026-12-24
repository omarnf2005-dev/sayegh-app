// M3.4c.3: ما تطبعه صفحة الطباعة، في الذاكرة كالسلة (cart.ts): قائمة قطع، أو ملصق تجريبي، ومن أين فُتحت لتعود إليه. لا يُحفظ في
// التخزين ولا في العنوان، فإعادة التحميل تفرغه (والصفحة تقول ذلك)، ولا يطول العنوان بمئات المعرّفات. ويُفرغ حين يتغيّر المتجر.
export type Job = { ids: string[]; test: boolean; back: string };

let cur: Job | null = null, sid = '';
/** يضبط ما يُطبع لهذا المتجر. */
export function setJob(store: string, j: Job): void { sid = store; cur = j; }
/** ما يُطبع لهذا المتجر، أو null. */
export const getJob = (store: string): Job | null => (store === sid ? cur : null);
