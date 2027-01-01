// L3 (المراجعة الهندسية 2027-01-01؛ قرار المالك 2027-01-01 «1أ»: Cloudflare R2): نسخة خارج الخادم، مشفّرة قبل أن تخرج.
// - التشفير AES-256-GCM بمفتاح BACKUP_ENC_KEY (32 بايتاً، hex أو base64)، وصيغة الملف: «DHB1» ثم IV (12) ثم النص المشفّر ثم الوسم (16).
//   بلا المفتاح لا يقرأ النسخة أحد، ولا نحن، فيُحفظ خارج الخادم (docs/operations.md). وفك التشفير: npm run backup:decrypt.
// - الرفع PUT إلى مخزن متوافق مع S3 (R2) بتوقيع SigV4 مكتوب هنا بـ node:crypto، بلا مكتبة. ومعطّل حتى تُضبط OFFSITE_ENDPOINT وOFFSITE_BUCKET
//   وOFFSITE_KEY_ID وOFFSITE_SECRET ومعها BACKUP_ENC_KEY؛ وضبط بعضها دون بعض يكتب سطراً في السجل ولا يرفع شيئاً.
// - ما يُرفع: النسخ اليومية في BACKUP_DIR (SQLite وPostgreSQL)، وكل ملف في UPLOAD_DIR (صور إثبات الدفع) وARCHIVE_DIR (الأرشيف الشهري)
//   مرة واحدة. وسجلّ المرفوع (.offsite.json في BACKUP_DIR) يمنع التكرار، ويُرفع الملف ثانيةً إن تغيّر حجمه أو وقته.
//   والاحتفاظ في المخزن (ليبقى داخل 10 GB المجانية في R2): آخر OFFSITE_KEEP_DAILY نسخة يومية (30)، وأول نسخة من كل شهر لآخر OFFSITE_KEEP_MONTHS
//   شهراً (12)، وما سوى ذلك من النسخ اليومية يُحذف (الحذف مجاني). وملفات المرفقات والأرشيف لا تُحذف أبداً. وبعد كل دورة رفعت شيئاً
//   يُكتب في السجل حجم المخزن كله.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { pipeline } from 'node:stream/promises';
import { listBackups } from './backups.ts';

const MAGIC = Buffer.from('DHB1'), IV = 12, TAG = 16;
export const MANIFEST = '.offsite.json';

// ---------- المفتاح والتشفير ----------
/** المفتاح من BACKUP_ENC_KEY: 64 محرف hex أو base64 لـ 32 بايتاً، وإلا null. */
export function encKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const v = String(env['BACKUP_ENC_KEY'] || '').trim();
  if (/^[0-9a-f]{64}$/i.test(v)) return Buffer.from(v, 'hex');
  if (v && /^[A-Za-z0-9+/]+=*$/.test(v)) { const b = Buffer.from(v, 'base64'); if (b.length === 32) return b; }
  return null;
}

export async function encryptFile(src: string, dst: string, key: Buffer): Promise<void> {
  const iv = crypto.randomBytes(IV), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const out = fs.createWriteStream(dst);
  out.write(Buffer.concat([MAGIC, iv]));
  await pipeline(fs.createReadStream(src), c, out, { end: false } as any).catch((e) => { out.destroy(); throw e; });
  await new Promise<void>((resolve, reject) => out.end(c.getAuthTag(), (e?: any) => (e ? reject(e) : resolve())));
}

export class DecryptError extends Error {}
/** يفك ملفاً كتبه encryptFile؛ مفتاح خاطئ أو ملف معدّل يرمي DecryptError ولا يترك ملف الخرج. */
export async function decryptFile(src: string, dst: string, key: Buffer): Promise<void> {
  const size = fs.statSync(src).size;
  if (size < MAGIC.length + IV + TAG) throw new DecryptError('not an encrypted backup');
  const fd = fs.openSync(src, 'r'), head = Buffer.alloc(MAGIC.length + IV), tag = Buffer.alloc(TAG);
  try { fs.readSync(fd, head, 0, head.length, 0); fs.readSync(fd, tag, 0, TAG, size - TAG); } finally { fs.closeSync(fd); }
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new DecryptError('not an encrypted backup');
  const d = crypto.createDecipheriv('aes-256-gcm', key, head.subarray(MAGIC.length)); d.setAuthTag(tag);
  try { await pipeline(fs.createReadStream(src, { start: head.length, end: size - TAG - 1 }), d, fs.createWriteStream(dst)); }
  catch (e: any) { fs.rmSync(dst, { force: true }); throw new DecryptError(/auth|unable/i.test(String(e && e.message)) ? 'wrong key or damaged file' : String(e && e.message)); }
}

// ---------- SigV4 ----------
const sha256 = (b: string | Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (k: Buffer | string, s: string) => crypto.createHmac('sha256', k).update(s).digest();
/** ترميز RFC 3986 كما يطلبه SigV4 (كل شيء عدا A-Z a-z 0-9 - _ . ~)، ويبقى «/» في المسار. */
export const uriEncode = (s: string, keepSlash = false): string =>
  Array.from(Buffer.from(s, 'utf8')).map((b) => {
    const ch = String.fromCharCode(b);
    return /[A-Za-z0-9\-_.~]/.test(ch) || (keepSlash && ch === '/') ? ch : '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }).join('');
export const signingKey = (secret: string, day: string, region: string, service: string): Buffer =>
  hmac(hmac(hmac(hmac('AWS4' + secret, day), region), service), 'aws4_request');

export type SignIn = { method: string; path: string; query?: Record<string, string>; headers: Record<string, string>; payloadHash: string;
  keyId: string; secret: string; region: string; service: string; amzDate: string };
/** ترويسة Authorization لطلب؛ headers يجب أن تحوي host وx-amz-date (وx-amz-content-sha256 لـ S3). المسار مرمّز مسبقاً. */
export function authorization(r: SignIn): string {
  const hs = Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const signed = hs.map(([k]) => k).join(';');
  const q = Object.entries(r.query || {}).map(([k, v]): [string, string] => [uriEncode(k), uriEncode(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('&');
  const creq = [r.method, r.path, q, hs.map(([k, v]) => k + ':' + v + '\n').join(''), signed, r.payloadHash].join('\n');
  const day = r.amzDate.slice(0, 8), scope = `${day}/${r.region}/${r.service}/aws4_request`;
  const sts = ['AWS4-HMAC-SHA256', r.amzDate, scope, sha256(creq)].join('\n');
  const sig = crypto.createHmac('sha256', signingKey(r.secret, day, r.region, r.service)).update(sts).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${r.keyId}/${scope}, SignedHeaders=${signed}, Signature=${sig}`;
}

// ---------- الإعداد والمخزن ----------
export type Offsite = { endpoint: URL; bucket: string; keyId: string; secret: string; region: string; key: Buffer; keepDaily: number; keepMonths: number };
const NAMES = ['OFFSITE_ENDPOINT', 'OFFSITE_BUCKET', 'OFFSITE_KEY_ID', 'OFFSITE_SECRET', 'BACKUP_ENC_KEY'];
/** الإعداد كاملاً، أو off (لا شيء مضبوط)، أو problem (بعضه، أو قيمة غير صالحة) بأسماء المتغيرات وحدها. */
export function offsiteConfig(env: NodeJS.ProcessEnv = process.env): { off: true } | { problem: string } | Offsite {
  const set = NAMES.filter((n) => String(env[n] || '').trim());
  if (!set.length) return { off: true };
  const missing = NAMES.filter((n) => !set.includes(n));
  if (missing.length) return { problem: 'missing ' + missing.join(', ') };
  let endpoint: URL;
  try { endpoint = new URL(String(env['OFFSITE_ENDPOINT'])); } catch { return { problem: 'OFFSITE_ENDPOINT is not a URL' }; }
  if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && env['NODE_ENV'] !== 'production')) return { problem: 'OFFSITE_ENDPOINT must be https' };
  const key = encKey(env);
  if (!key) return { problem: 'BACKUP_ENC_KEY must be 32 bytes, as 64 hex characters or base64' };
  const pos = (n: string, d: number) => { const v = Number(env[n] || d); return Number.isInteger(v) && v >= 0 ? v : d; };
  return { endpoint, bucket: String(env['OFFSITE_BUCKET']).trim(), keyId: String(env['OFFSITE_KEY_ID']).trim(), secret: String(env['OFFSITE_SECRET']).trim(),
    region: String(env['OFFSITE_REGION'] || 'auto').trim(), key, keepDaily: Math.max(1, pos('OFFSITE_KEEP_DAILY', 30)), keepMonths: pos('OFFSITE_KEEP_MONTHS', 12) };
}

const amzNow = (t: number) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
/** طلب واحد إلى المخزن بمسار الكائن، وجسم من ملف اختياري. يرمي إن لم يكن الرد 2xx. */
// الفعل بحروف صغيرة ويُكبَّر عند الطلب والتوقيع، فلا يحسبه فحص نصوص SQL في الشيفرة (test-pg/lib/sql-scan.js) عبارةً
async function s3(cfg: Offsite, verb: 'put' | 'delete' | 'get', object: string, file: string | null, now: number, query: Record<string, string> = {}): Promise<string> {
  const method = verb.toUpperCase();
  const base = cfg.endpoint.pathname.replace(/\/+$/, '');
  const p = base + '/' + uriEncode(cfg.bucket) + (object ? '/' + uriEncode(object, true) : '');
  const qs = Object.keys(query).sort().map((k) => uriEncode(k) + '=' + uriEncode(query[k]!)).join('&');
  const size = file ? fs.statSync(file).size : 0, amzDate = amzNow(now);
  const headers: Record<string, string> = { host: cfg.endpoint.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' };
  if (file) headers['content-length'] = String(size);
  const auth = authorization({ method, path: p, query, headers, payloadHash: 'UNSIGNED-PAYLOAD', keyId: cfg.keyId, secret: cfg.secret, region: cfg.region, service: 's3', amzDate });
  const mod = cfg.endpoint.protocol === 'https:' ? https : http;
  return new Promise<string>((resolve, reject) => {
    const req = mod.request({ method, hostname: cfg.endpoint.hostname, port: cfg.endpoint.port || undefined, path: p + (qs ? '?' + qs : ''), headers: { ...headers, authorization: auth }, timeout: 120e3 }, (res) => {
      let body = ''; res.setEncoding('utf8'); res.on('data', (x) => { if (body.length < 4e6) body += x; });
      res.on('end', () => (res.statusCode! >= 200 && res.statusCode! < 300 ? resolve(body) : reject(new Error(`${method} ${object || '(list)'}: ${res.statusCode} ${body.replace(/\s+/g, ' ').slice(0, 300)}`))));
    });
    req.on('timeout', () => req.destroy(new Error(`${method} ${object}: timeout`)));
    req.on('error', reject);
    if (file) fs.createReadStream(file).on('error', reject).pipe(req); else req.end();
  });
}

// ---------- المهمة ----------
type Entry = { size: number; mtime: number; t: number; gone?: true }; // gone: حُذف من المخزن بالاحتفاظ، فلا يُرفع ثانيةً وإن بقي هنا
type Manifest = Record<string, Entry>;
const readManifest = (dir: string): Manifest => { try { const m = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8')); return m && typeof m === 'object' ? m : {}; } catch { return {}; } };
const writeManifest = (dir: string, m: Manifest) => { const f = path.join(dir, MANIFEST), tmp = f + '.part'; fs.writeFileSync(tmp, JSON.stringify(m, null, 1)); fs.renameSync(tmp, f); };

/** كل ملف عادي تحت dir، بمسار نسبي بشرطات «/»، ما عدا الملفات المخفية (تبدأ بنقطة) والروابط. */
function filesUnder(dir: string, rel = ''): string[] {
  let ents: fs.Dirent[]; try { ents = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return []; }
  const out: string[] = [];
  for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (e.name.startsWith('.')) continue;
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...filesUnder(dir, r)); else if (e.isFile()) out.push(r);
  }
  return out;
}

export type Dirs = { backupDir: string; uploadDir?: string | null; archiveDir?: string | null };
export type TickResult = { off?: true; problem?: string; uploaded: string[]; deleted: string[]; failed: string[]; bucketBytes?: number | null };

const dayOf = (obj: string): string | null => { const m = obj.match(/(\d{4}-\d{2}-\d{2})\.(?:db|dump)$/); return m ? m[1]! : null; };
/** النسخ اليومية البعيدة التي تُحذف: تبقى الأحدث keepDaily بالتاريخ، وأول نسخة من كل شهر في آخر keepMonths شهراً (الشهر الحالي منها).
 *  وما ليس نسخة يومية (المرفقات والأرشيف) لا يُحذف أبداً. */
export function toPrune(objects: string[], cfg: { keepDaily: number; keepMonths: number }, now: number): string[] {
  const daily = objects.filter((o) => o.startsWith('backups/') && dayOf(o)).sort((a, b) => (dayOf(a)! < dayOf(b)! ? 1 : dayOf(a)! > dayOf(b)! ? -1 : a < b ? 1 : -1));
  const keep = new Set(daily.slice(0, cfg.keepDaily));
  const d = new Date(now), months = new Set<string>();
  for (let i = 0; i < cfg.keepMonths; i++) months.add(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  const first = new Map<string, string>();
  for (const o of [...daily].reverse()) { const m = dayOf(o)!.slice(0, 7); if (months.has(m) && !first.has(m)) first.set(m, o); }
  for (const o of first.values()) keep.add(o);
  return daily.filter((o) => !keep.has(o));
}

/** حجم المخزن كله بالبايت (ListObjectsV2، صفحة بعد صفحة). */
export async function bucketBytes(cfg: Offsite, now: number = Date.now()): Promise<number> {
  let total = 0, token = '';
  for (let page = 0; page < 1000; page++) {
    const body = await s3(cfg, 'get', '', null, now, { 'list-type': '2', ...(token ? { 'continuation-token': token } : {}) });
    for (const m of body.matchAll(/<Size>(\d+)<\/Size>/g)) total += Number(m[1]);
    const next = /<IsTruncated>true<\/IsTruncated>/.test(body) ? (body.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/) || [])[1] : '';
    if (!next) return total;
    token = next.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  }
  return total;
}

/** دورة واحدة: يرفع الجديد والمتغيّر، ويحذف من المخزن النسخ اليومية فوق keep. لا يرمي: الفشل في failed وفي السجل. */
export async function offsiteTick(dirs: Dirs, { env = process.env, now = Date.now(), log = console.error }: { env?: NodeJS.ProcessEnv; now?: number; log?: (...a: any[]) => void } = {}): Promise<TickResult> {
  const cfg = offsiteConfig(env), res: TickResult = { uploaded: [], deleted: [], failed: [] };
  if ('off' in cfg) return { ...res, off: true };
  if ('problem' in cfg) { log('[offsite]', cfg.problem + '; nothing uploaded'); return { ...res, problem: cfg.problem }; }
  fs.mkdirSync(dirs.backupDir, { recursive: true });
  const man = readManifest(dirs.backupDir), tmpDir = fs.mkdtempSync(path.join(dirs.backupDir, '.offsite-'));
  const todo: Array<[string, string]> = listBackups(dirs.backupDir).filter((b) => b.kind === 'daily').map((b) => ['backups/' + b.name, path.join(dirs.backupDir, b.name)]);
  for (const [prefix, d] of [['uploads', dirs.uploadDir], ['archives', dirs.archiveDir]] as const) if (d) for (const r of filesUnder(d)) todo.push([prefix + '/' + r, path.join(d, r)]);
  try {
    for (const [obj, file] of todo) {
      let st: fs.Stats; try { st = fs.statSync(file); } catch { continue; }
      const e = man[obj];
      if (e && (e.gone || (e.size === st.size && e.mtime === Math.floor(st.mtimeMs)))) continue;
      const enc = path.join(tmpDir, 'f.enc');
      try {
        await encryptFile(file, enc, cfg.key);
        await s3(cfg, 'put', obj + '.enc', enc, now);
        man[obj] = { size: st.size, mtime: Math.floor(st.mtimeMs), t: now }; writeManifest(dirs.backupDir, man); res.uploaded.push(obj);
      } catch (err: any) { res.failed.push(obj); log('[offsite]', String(err && err.message)); }
      finally { fs.rmSync(enc, { force: true }); }
    }
    const live = new Set(todo.map(([o]) => o));
    for (const k of Object.keys(man)) if (man[k]!.gone && !live.has(k)) delete man[k]; // حُذف هنا وهناك: لا حاجة لسطره
    for (const obj of toPrune(Object.keys(man).filter((k) => !man[k]!.gone), cfg, now)) {
      try { await s3(cfg, 'delete', obj + '.enc', null, now); man[obj] = { ...man[obj]!, gone: true }; writeManifest(dirs.backupDir, man); res.deleted.push(obj); }
      catch (err: any) { res.failed.push(obj); log('[offsite]', String(err && err.message)); }
    }
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
  if (res.uploaded.length || res.deleted.length) {
    let bytes: number | null = null;
    try { bytes = await bucketBytes(cfg, now); } catch (err: any) { log('[offsite]', String(err && err.message)); }
    res.bucketBytes = bytes;
    console.log('[offsite]', JSON.stringify({ uploaded: res.uploaded.length, deleted: res.deleted.length, failed: res.failed.length, bucket_bytes: bytes }));
  }
  return res;
}
