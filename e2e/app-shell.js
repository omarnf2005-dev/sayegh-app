// M3.1.0 (خطة M3.1): قشرة الواجهة الجديدة في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/ (npm run build:web:e2e: الإعداد نفسه
// بصيغة iife، لأن jsdom لا يشغّل <script type="module">). يفشل إن غاب البناء، ولا يتخطّى. ويثبت: الصفحة عربية من اليمين، والرابط المباشر
// إلى شاشة يعمل (History API في الموجّه)، والتنقّل بالرابط بلا إعادة تحميل، والرجوع في المتصفح، والأصل المفقود يبقى 404.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=5000)=>{const end=Date.now()+ms;while(Date.now()<end){if(fn())return true;await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]}) // لا شبكة خارجية (الخطوط)
 const load=async(p,beforeParse)=>{
  const r=await fetch(base+p);assert.equal(r.status,200,p);assert.equal(r.headers.get('cache-control'),p.startsWith('/app/admin')?'no-store':'no-cache',p);
  const html=(await r.text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,...(beforeParse?{beforeParse}:{})});
  assert.ok(await until(()=>dom.window.document.querySelector('h1')),'rendered '+p);return dom};
 const h1=d=>d.window.document.querySelector('h1').textContent;
 // 1) البداية
 const home=await load('/app/');
 assert.equal(home.window.document.documentElement.lang,'ar');assert.ok(!home.window.document.querySelector('link[data-ckb-font]'),'Arabic loads no Kurdish font');assert.equal(home.window.document.documentElement.dir,'rtl');
 assert.ok(await until(()=>home.window.location.pathname==='/app/login'&&h1(home)==='تسجيل الدخول'),'the home needs a session: to the login (M3.4b.1)');home.window.close();
 // L.12.0 و L.12.1: اللغة الكردية المحفوظة تحمّل قاموسها وخطها قبل أول رسم، والاتجاه من اليمين
 const ku=await load('/app/login',w=>{w.localStorage.setItem('dhahab_lang','ckb')});
 assert.equal(ku.window.document.documentElement.lang,'ckb');assert.equal(ku.window.document.documentElement.dir,'rtl');
 assert.equal(h1(ku),'چوونەژوورەوە','the Kurdish sign-in title (L.12.1)');
 assert.ok(!ku.window.document.querySelector('link[href*="fonts.googleapis"]'),'U-fonts: the Kurdish font is the app\'s own (:root:lang(ckb) in index.css), no Google link');ku.window.close();
 // 2) رابط مباشر إلى شاشة غير موجودة: الصفحة نفسها، والموجّه يعرض «غير موجودة»
 const nf=await load('/app/no-such/screen');const w=nf.window;
 assert.equal(h1(nf),'الصفحة غير موجودة');
 const a=w.document.querySelector('main a');assert.equal(a.getAttribute('href'),'/app/');
 // نقرة مع Ctrl لا يمنعها الموجّه (تبويب جديد)
 const ctrl=new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0,ctrlKey:true});a.addEventListener('click',e=>e.preventDefault(),{once:true});a.dispatchEvent(ctrl);
 assert.equal(w.location.pathname,'/app/no-such/screen','Ctrl+click does not navigate inside the app');
 // 3) نقرة عادية: تنقّل بلا إعادة تحميل
 w.__same=1;a.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
 assert.ok(await until(()=>w.location.pathname==='/app/login'&&h1(nf)==='تسجيل الدخول'),'navigated home, then to the login without a session');assert.equal(w.__same,1,'no reload');
 // 4) الرجوع
 w.history.back();assert.ok(await until(()=>h1(nf)==='الصفحة غير موجودة'),'back');
 assert.equal(w.location.pathname,'/app/no-such/screen');w.close();
 // 5) الأصل المفقود وما فيه نقطة يبقيان 404
 for(const p of ['/app/assets/missing.js','/app/x.js','/app/assets/','/app/assets'])assert.equal((await fetch(base+p)).status,404,p);
 // 6) M4.0.0: الجديدة تسجّل عامل الخدمة بنفسها (/sw.js، مرة واحدة)، ولوحة المنصة لا تسجّله، والصفحة تربط الـ manifest والأيقونة
 const reg=async p=>{const calls=[];const d=await load(p,w=>Object.defineProperty(w.navigator,'serviceWorker',{value:{register:(u,o)=>{calls.push([u,o]);return Promise.resolve({})}}}));
  const doc=d.window.document;d.window.close();return {calls,manifest:doc.querySelector('link[rel=manifest]')?.getAttribute('href'),icon:doc.querySelector('link[rel=icon]')?.getAttribute('href')}};
 const st=await reg('/app/');assert.deepEqual(st.calls,[['/sw.js',undefined]],'the store app registers the service worker');
 assert.equal(st.manifest,'/manifest.webmanifest');assert.equal(st.icon,'/icon.svg');
 assert.equal((await reg('/app/inventory')).calls.length,1,'from any screen');
 assert.deepEqual((await reg('/app/admin/login')).calls,[],'the owner panel does not');
 for(const [p,t] of [['/manifest.webmanifest','application/manifest+json'],['/icon.svg','image/svg+xml'],['/sw.js','text/javascript']]){const r=await fetch(base+p);assert.equal(r.status,200,p);assert.ok(r.headers.get('content-type').startsWith(t),p)}
 console.log('APP SHELL OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
