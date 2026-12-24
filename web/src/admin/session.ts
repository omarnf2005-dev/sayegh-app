// M3.8.0 (القرار 2): جلسة مدير المنصة منفصلة عن جلسة المتجر، في sessionStorage بالمفتاحين نفسيهما في القديمة (adm_token وadm_admin)،
// ولا شيء منها في localStorage ولا في dhahab_client_v1. والخروج يمحو المفتاحين وحدهما (القديمة تمحو sessionStorage كله).
import type { Admin, Role } from './labels.ts';

export type SessionStorage = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
export const TOKEN = 'adm_token', ADMIN = 'adm_admin';
export type Session = { token: string; admin: Admin };

const ROLES: readonly Role[] = ['owner', 'support', 'finance'];

/** الجلسة المحفوظة، أو null إن غاب أحد المفتاحين أو فسد. */
export function readSession(s: SessionStorage): Session | null {
  const token = s.getItem(TOKEN);
  if (!token) return null;
  let a: unknown;
  try { a = JSON.parse(s.getItem(ADMIN) || 'null'); } catch { return null; }
  if (!a || typeof a !== 'object') return null;
  const { id, name, role } = a as Record<string, unknown>;
  if (typeof id !== 'string' || typeof name !== 'string' || !ROLES.includes(role as Role)) return null;
  return { token, admin: { id, name, role: role as Role } };
}
export function saveSession(s: SessionStorage, x: Session): void {
  s.setItem(TOKEN, x.token);
  s.setItem(ADMIN, JSON.stringify(x.admin));
}
export function clearSession(s: SessionStorage): void {
  s.removeItem(TOKEN);
  s.removeItem(ADMIN);
}
