// M3.8.6 (خطة M3.8، القرار 11): روابط اللوحة القديمة (/admin) إلى لوحة المنصة الجديدة (/app/admin)، في jsdom على الخادم الحقيقي.
// يثبت: «جرّب الدخول الجديد» في الدخول، و«جرّب الشاشة الجديدة» في كل قسم إلى القسم نفسه (والمدفوعات إلى تبويبها)، والرابط يفتح القسم في الجديدة
// بالجلسة نفسها بلا دخول جديد، ولا رابط حين لا بناء للجديدة (مجلد بلا بناء كـ e2e/app-login.js) (HEAD /app/admin/login ليس 200)، بلا تحويل تلقائي.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,ResourceLoader,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),A=require('../admin');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST})),bare=http.createServer(createApp(db,{webDir:path.join(DIST,'no-build')}));
 await new Promise(r=>srv.listen(0,r));await new Promise(r=>bare.listen(0,r));
 const base='http://localhost:'+srv.address().port,base0='http://localhost:'+bare.address().port;
 const owner=await A.createAdmin(db,{name:'owner1',password:'admin-pass-123',role:'owner'}),fin=await A.createAdmin(db,{name:'fin1',password:'admin-pass-123',role:'finance'});
 const login=async(name,a)=>{const r=await (await fetch(base+'/admin/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name,password:'admin-pass-123',code:totp(a.totp_secret)})})).json();return {token:r.token,admin:r.admin}};
 const so=await login('owner1',owner),sf=await login('fin1',fin);
 const vc=()=>{const v=new VirtualConsole();v.on('jsdomError',e=>{if(!/Not implemented|navigation/i.test(e.message))console.error(e)});return v};
 const old=async(b,seed)=>{const dom=await JSDOM.fromURL(b+'/old/admin',{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc(),beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,b+'/'),o);if(seed){w.sessionStorage.setItem('adm_token',seed.token);w.sessionStorage.setItem('adm_admin',JSON.stringify(seed.admin))}}});return dom.window};
 const link=w=>{const a=w.document.querySelector('#nwa a');return a&&[a.textContent,a.getAttribute('href')]};

 // 1) الدخول في القديمة: «جرّب الدخول الجديد»
 let w=await old(base);assert.ok(await until(()=>link(w)),'the login link');assert.deepEqual(link(w),['جرّب الدخول الجديد','/app/admin/login']);
 assert.equal(w.location.pathname,'/old/admin','no redirect');

 // 2) كل قسم إلى القسم نفسه، والمدفوعات إلى تبويبها
 w=await old(base,so);
 const MAP={home:'/app/admin',subs:'/app/admin/subs',plans:'/app/admin/plans',settings:'/app/admin/settings',payments:'/app/admin/payments',legal:'/app/admin/legal',admins:'/app/admin/admins',audit:'/app/admin/audit'};
 for(const [v,href] of Object.entries(MAP)){w.eval(`go('${v}')`);assert.ok(await until(()=>{const l=link(w);return l&&l[1]===href}),v+' → '+href);assert.equal(link(w)[0],'جرّب الشاشة الجديدة',v)}
 for(const t of ['refunds','methods']){w.eval(`S.pay.tab='${t}';go('payments')`);assert.ok(await until(()=>{const l=link(w);return l&&l[1]==='/app/admin/payments?tab='+t}),t)}
 w.eval("S.pay.tab='orders';go('payments')");assert.ok(await until(()=>{const l=link(w);return l&&l[1]==='/app/admin/payments'}),'orders');
 assert.equal(w.document.querySelectorAll('#nwa').length,1,'one link');
 // المالية: أقسامها وحدها، والرابط لكل منها
 w=await old(base,sf);w.eval("go('audit')");assert.ok(await until(()=>{const l=link(w);return l&&l[1]==='/app/admin/audit'}),'finance: the audit');

 // 3) الرابط يفتح القسم في الجديدة بالجلسة نفسها
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const html=(await (await fetch(base+'/app/admin/plans')).text()).replace(/<script type="module" crossorigin/g,'<script defer');
 const dom=new JSDOM(html,{url:base+'/app/admin/plans',runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,virtualConsole:vc(),beforeParse(nw){nw.fetch=(u,o)=>fetch(new URL(u,base+'/'),o);
  for(const [k,v] of Object.entries(w.sessionStorage))nw.sessionStorage.setItem(k,v)}}); // الجلسة التي تركتها القديمة كما هي
 assert.ok(await until(()=>dom.window.document.querySelector('section[aria-label="جدول الباقات"] tbody tr')),'the new section with the same session');
 assert.equal(dom.window.location.pathname,'/app/admin/plans','no new login');

 // 4) بلا بناء للجديدة: منذ M4.1.1 تجيب /app/admin بلا بناء بصفحة «لم تُبنَ الواجهة» (لأن /admin يحوّل إليها)، فيظهر الرابط في القديمة
 //    (على /old/admin حتى تُحذف في M4.1.2)، ويفتح تلك الصفحة.
 w=await old(base0);assert.ok(await until(()=>link(w)),'no build: the login link, to the short page');assert.deepEqual(link(w),['جرّب الدخول الجديد','/app/admin/login']);
 const nb=await (await fetch(base0+'/app/admin/login')).text();assert.match(nb,/لم تُبنَ الواجهة/,'the page the link opens without a build');

 srv.close();bare.close();console.log('app-admin-links OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
