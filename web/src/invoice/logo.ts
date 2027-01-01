// L.2 (plans/logo-plan.md، طلب المالك 2027-01-01): تصغير شعار المحل على الجهاز قبل الرفع، بلا مكتبة. يرفض غير PNG وJPEG وWebP
// وما فوق 5 ميغابايت قبل قراءته، ثم يرسمه على canvas بأطول ضلع 512 بكسل (لا يكبّر صورة أصغر) بتنعيم عالٍ فتبقى الشفافية والنسبة،
// ويحفظه WebP بجودة 0.9 نزولاً إلى 0.6 حتى 60 كيلوبايت، وPNG إن لم يصنع المتصفح WebP. وإن بقي فوق 100 كيلوبايت (حد الخادم) جرّب
// 384 ثم 256 بكسل. والخادم يعيد الفحص كله (lib/domain/logo.ts).
import { t } from '../i18n/t.ts';

export const LOGO_IN_MAX = 5 * 1024 * 1024, LOGO_GOOD = 60 * 1024, LOGO_MAX = 100 * 1024, SIDES = [512, 384, 256], MIN_SIDE = 16;
const QUALITY = [0.9, 0.8, 0.7, 0.6];
/** بايتات الصورة في data: URL بـ base64. */
export const bytesOf = (d: string): number => { const b = d.slice(d.indexOf(',') + 1); return Math.floor(b.length * 3 / 4) - (b.endsWith('==') ? 2 : b.endsWith('=') ? 1 : 0); };

function readImage(file: File): Promise<HTMLImageElement> {
  return new Promise((ok, bad) => {
    const fail = () => bad(new Error(t('invinfo.38')));
    const r = new FileReader();
    r.onerror = fail;
    r.onload = () => { const im = new Image(); im.onerror = fail; im.onload = () => ok(im); im.src = String(r.result); };
    r.readAsDataURL(file);
  });
}

/** الشعار مصغَّراً، data: URL بـ WebP أو PNG، أو يرمي برسالة للمالك. */
export async function shrinkLogo(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error(t('invinfo.37'));
  if (file.size > LOGO_IN_MAX) throw new Error(t('invinfo.36'));
  const im = await readImage(file);
  if (Math.min(im.width, im.height) < MIN_SIDE) throw new Error(t('invinfo.38'));
  let best = '';
  for (const side of SIDES) {
    const k = Math.min(1, side / Math.max(im.width, im.height)), c = document.createElement('canvas');
    c.width = Math.max(MIN_SIDE, Math.round(im.width * k)); c.height = Math.max(MIN_SIDE, Math.round(im.height * k));
    const x = c.getContext('2d');
    if (!x) throw new Error(t('invinfo.39'));
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(im, 0, 0, c.width, c.height);
    for (const q of QUALITY) {
      let d = c.toDataURL('image/webp', q);
      if (!d.startsWith('data:image/webp')) d = c.toDataURL('image/png'); // المتصفح لا يصنع WebP
      const n = bytesOf(d);
      if (n <= LOGO_MAX && (!best || n < bytesOf(best))) best = d;
      if (n <= LOGO_GOOD || !d.startsWith('data:image/webp')) break;
    }
    if (best) return best; // حتى 60 كيلوبايت، أو بين 60 و100 بأكبر ضلع ممكن: أوضح من تصغير أكثر
  }
  throw new Error(t('invinfo.39'));
}
