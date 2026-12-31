// L.12 (docs/migration-plan.md «17. L»): القاموس الكردي السوراني (بالحرف العربي) للجزء الرئيسي، بمفاتيح ar.ts نفسها. يُملأ شاشة
// شاشة، وكل PR معه ملف مراجعة يضع كل نص كردي بجانب العربي. والمفتاح الغائب يظهر بالعربية. والحارس test-pg/i18n.test.js: كل مفتاح
// هنا في ar.ts، وخاناته {name} هي خانات العربي نفسها.
import type { Key } from './ar.ts';

export const ckb: Readonly<Partial<Record<Key, string>>> = {};
