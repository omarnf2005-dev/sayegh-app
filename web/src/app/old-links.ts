// M4.0.1 (docs/migration-plan.md «M4.0: PR plan»، القرار 4): روابط الواجهة القديمة المحفوظة /#<قسم> تفتح الشاشة الجديدة المقابلة بعد أن
// صار / يخدم الجديدة. الأقسام وأدوارها كـ NAV في public/mods1.js، والقسم الذي لا يراه الدور يفتح الرئيسية، والخادم هو الحكم كما في الشاشات.
// و«الامتثال القانوني» و«سجل التدقيق» تبويبان في التقارير بلا رابط، فيفتحان التقارير.
export const OLD_SCREENS: Record<string, string> = {
  home: '/', tr: '/treasury', pos: '/sale', ex: '/exchange', iv: '/invoices', inv: '/inventory', am: '/amanat', br: '/branches',
  cu: '/customers', wa: '/messages', wk: '/workshop', sp: '/suppliers',
  an: '/analytics?tab=an', fc: '/analytics?tab=fc', wi: '/analytics?tab=wi', vz: '/analytics?tab=vz', ao: '/analytics?tab=ao', ai: '/analytics?tab=ai',
  rp: '/reports', lg: '/reports', au: '/reports', pr: '/prices', st: '/store-settings', us: '/users', api: '/api-keys', imp: '/import', rv: '/review',
};
export const OLD_ROLES: Record<string, readonly string[]> = {
  owner: ['home', 'tr', 'pos', 'ex', 'iv', 'inv', 'am', 'br', 'cu', 'wa', 'wk', 'sp', 'an', 'fc', 'wi', 'vz', 'ao', 'ai', 'rp', 'lg', 'au', 'pr', 'st', 'us', 'api', 'imp', 'rv'],
  seller: ['home', 'pos', 'ex', 'iv', 'inv', 'am', 'cu', 'rv'],
  accountant: ['home', 'tr', 'rp', 'lg', 'au', 'iv', 'wk', 'sp', 'an', 'fc', 'vz'],
};

/** العنوان الجديد لرابط قديم (/ أو /index.html مع #<قسم>)، أو null لما ليس رابطاً قديماً. بلا دخول تُفتح الشاشة، وهي تطلب الدخول. */
export function oldLink(pathname: string, hash: string, role: string | undefined): string | null {
  if (pathname !== '/' && pathname !== '/index.html') return null;
  const id = hash.replace(/^#/, '');
  if (!id || !Object.hasOwn(OLD_SCREENS, id)) return null;
  if (role !== undefined && !(OLD_ROLES[role] ?? []).includes(id)) return '/app/';
  return '/app' + OLD_SCREENS[id];
}
