// M3.2.4: قوالب رسائل واتساب الافتراضية وأسماؤها، نُسخت حرفياً من TPL_DEF وTPL_LBL في public/mods1.js (بلا «رسالة حرّة» التي لا تُضبط في الإعدادات).
// ومنذ P4-U.4 أربعة قوالب للموردين والورش بعدها، لم تكن في القديمة.
// الإعداد st.tpl نص JSON بما خالف الافتراضي فقط، كما saveSt2 وtpl().
import { t } from '../i18n/t.ts';
export const TPL_DEF: Record<string, string> = {
  "amanat_before": t('tpl.1'),
  "amanat_due": t('tpl.2'),
  "amanat_late": t('tpl.3'),
  "thanks": t('tpl.4'),
  "offer": t('tpl.5'),
  "custom": t('tpl.6'),
  // P4-U.4 (د3، موافقة المالك الصريحة 2026-12-25): من واتساب صاحب المحل إلى المورد والورشة. النصوص مسودات P4-S.4، تُعرض على المالك.
  "po_order": t('tpl.7'),
  "wo_order": t('tpl.8'),
  "po_late": t('tpl.9'),
  "wo_late": t('tpl.10')
};
export const TPL_LBL: Record<string, string> = {
  "amanat_before": t('tpl.11'),
  "amanat_due": t('tpl.12'),
  "amanat_late": t('tpl.13'),
  "thanks": t('tpl.14'),
  "offer": t('tpl.15'),
  "custom": t('tpl.16'),
  "po_order": t('tpl.17'),
  "wo_order": t('tpl.18'),
  "po_late": t('tpl.19'),
  "wo_late": t('tpl.20')
};
export const TPL_KEYS = Object.keys(TPL_DEF).filter((k) => k !== 'custom');
