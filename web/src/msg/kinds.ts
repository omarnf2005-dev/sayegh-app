// P4-U.1: أنواع رسائل المنصة (KINDS في lib/domain/messages.ts) بتسمياتها ولونها ورمزها، فلا يُعرف النوع باللون وحده.
import { t } from '../i18n/t.ts';
export const KINDS = ['info', 'warning', 'promo', 'maintenance', 'critical'] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_LABEL: Record<Kind, string> = { info: t('msg.info'), warning: t('msg.warning'), promo: t('msg.promo'), maintenance: t('msg.maintenance'), critical: t('msg.critical') };
export const KIND_TONE: Record<Kind, string> = { info: 'text-info border-info/40', warning: 'text-warn border-warn/50', promo: 'text-gold-ink border-line', maintenance: 'text-info border-info/40', critical: 'text-bad border-bad/50' };
export const KIND_MARK: Record<Kind, string> = { info: 'i', warning: '!', promo: '★', maintenance: '⚙', critical: '!!' };
export const kindOf = (k: unknown): Kind => (KINDS as readonly string[]).includes(String(k)) ? (k as Kind) : 'info';
