// Migration CLI (M1.2b): `status` (read-only) and `apply`. The connection string comes ONLY from DATABASE_URL and is never printed:
// errors are reduced to class, SQLSTATE and a sanitized message, so no URL, host, user, password or database name reaches the output.
import postgres from 'postgres';
import { migrate, status } from './migrate.ts';

const USAGE = 'usage: migrate-cli.ts <status|apply>  (connection string from the DATABASE_URL environment variable)';

// Everything that identifies the target: the whole URL, its parts (also percent-decoded), and anything shaped like a URL, IP or host:port.
export function sanitize(message: string, url: string): string {
  const secrets = new Set<string>([url]);
  try {
    const u = new URL(url);
    for (const part of [u.username, u.password, u.hostname, u.host, u.pathname.replace(/^\//, ''), u.search, u.port]) {
      secrets.add(part);
      try { secrets.add(decodeURIComponent(part)); } catch { /* keep the raw part only */ }
    }
    for (const v of u.searchParams.values()) secrets.add(v);
  } catch { /* an unparsable URL is covered by the whole-string replacement and the patterns below */ }
  let out = message;
  for (const s of [...secrets].filter((x) => x.length > 0).sort((a, b) => b.length - a.length)) out = out.split(s).join('[redacted]');
  out = out
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[redacted]')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '[redacted]')
    .replace(/\[[0-9a-f:]+\](?::\d+)?/gi, '[redacted]');
  return out.replace(/\s+/g, ' ').trim().slice(0, 300);
}

function describeError(e: unknown, url: string): string {
  const err = (e ?? {}) as { name?: unknown; code?: unknown; message?: unknown; syscall?: unknown; address?: unknown };
  const cls = e instanceof Error ? e.constructor.name : typeof e;
  const code = typeof err.code === 'string' ? ` [${err.code}]` : '';
  // Network-level failures carry host/address details by nature: report only the code.
  const network = err.syscall !== undefined || err.address !== undefined;
  const msg = network ? 'could not connect to the database' : sanitize(typeof err.message === 'string' ? err.message : '', url);
  return `${cls}${code}${msg ? `: ${msg}` : ''}`;
}

const list = (xs: { version: number; name: string }[]): string => (xs.length ? xs.map((x) => `  ${String(x.version).padStart(4, '0')} ${x.name}`).join('\n') : '  (none)');

export async function main(argv: string[], env: NodeJS.ProcessEnv, out: (s: string) => void, err: (s: string) => void): Promise<number> {
  const cmd = argv[0];
  if (cmd !== 'status' && cmd !== 'apply') { err(USAGE); return 2; }
  const url = env['DATABASE_URL'];
  if (!url) { err('DATABASE_URL is not set'); return 2; }
  let sql: postgres.Sql | undefined;
  try {
    sql = postgres(url, { max: 1, onnotice: () => {}, connect_timeout: 15 });
    if (cmd === 'status') {
      const s = await status(sql);
      out(`applied:\n${list(s.applied)}\npending:\n${list(s.pending)}\nproblems:${s.problems.length ? '' : ' none'}`);
      for (const p of s.problems) out(`  - ${sanitize(p, url)}`);
      return s.problems.length ? 1 : 0;
    }
    const r = await migrate(sql);
    out(r.applied.length ? `applied:\n${r.applied.map((f) => `  ${f}`).join('\n')}` : 'nothing to apply');
    if (r.skipped.length) out(`already applied: ${r.skipped.length}`);
    return 0;
  } catch (e) {
    err(`${cmd} failed: ${describeError(e, url)}`);
    return 1;
  } finally {
    await sql?.end({ timeout: 5 }).catch(() => {});
  }
}

process.exitCode = await main(process.argv.slice(2), process.env, (s) => console.log(s), (s) => console.error(s));
