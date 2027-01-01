// M3.8.1 (خطة M3.8): دخول لوحة مالك المنصة الجديدة (/app/admin/login) وإطارها في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/.
// يثبت: بلا جلسة يُفتح الدخول، والفحص قبل الإرسال، ورسالة الخادم (والقفل بعد خمس محاولات)، والدخول بمدير حقيقي ورمز حقيقي يحفظ
// الجلسة في sessionStorage وحده (adm_token وadm_admin) ثم الرئيسية، والأقسام بأدوار NAV للمالك والمالية والدعم، والقسم الذي ليس للدور،
// والمسار غير المعروف، والهاتف وزر «القائمة»، وانتهاء الجلسة (401 من /me) برسالتها، ودون اتصال تنبيه واحد، و«خروج»، وترويسات الصفحة.
// وCSP (طلب المنسّق على #275): jsdom لا يطبّقها، فيراقب cspWatch كل ما تمنعه لو حدث (سكربت مضمّن أو من أصل آخر، وعنصر style، وسمة حدث
// مضمّنة، ورابط بمخطط javascript، وeval وnew Function وسلسلة في setTimeout، وصورة أو نمط أو طلب من أصل غير مسموح) على كل حالة،
// ويُثبت أولاً أنه يلتقط كل نوع. وتجربة متصفح حقيقي (حدث securitypolicyviolation) تبقى قبل الإطلاق.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),A=require('../admin');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const CSP="default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";

const {cspWatch}=require('./csp-watch.js');

(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));const base='http://localhost:'+srv.address().port;
 const owner=await A.createAdmin(db,{name:'owner1',password:'admin-pass-123',role:'owner'}),fin=await A.createAdmin(db,{name:'fin1',password:'admin-pass-123',role:'finance'}),sup=await A.createAdmin(db,{name:'sup1',password:'admin-pass-123',role:'support'});
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};

 // 0) المراقب نفسه يلتقط كل نوع (على صفحة فارغة من الأصل نفسه)
 {const v=[],dom=new JSDOM('<!doctype html><body></body>',{url:base+'/app/admin',runScripts:'dangerously',beforeParse(w){w.fetch=()=>Promise.resolve({});cspWatch(w,base,v)}}),w=dom.window,d=w.document;
  const add=h=>{const x=d.createElement('div');x.innerHTML=h;d.body.appendChild(x)};
  add('<b onclick="1">x</b>');add('<a href="javascript:void(0)">x</a>');add('<style>b{}</style>');add('<link rel="stylesheet" href="https://evil.example/a.css">');
  add('<img src="https://evil.example/a.png">');add('<iframe></iframe>');const s=d.createElement('script');s.textContent='1';d.body.appendChild(s);
  const s2=d.createElement('script');s2.src='https://evil.example/a.js';d.body.appendChild(s2);
  w.eval('1');new w.Function('return 1');w.setTimeout('1',0);w.fetch('https://evil.example/x');
  const ok=d.createElement('div');ok.innerHTML='<img src="blob:x"><img src="data:image/png;base64,AA=="><link rel="stylesheet" href="/app/assets/a.css"><a href="/app/admin">x</a><script src="/app/assets/a.js"></script>';d.body.appendChild(ok);
  await wait(50);
  for(const k of ['handler b onclick','javascript: a','style element','stylesheet from https://evil.example/a.css','image from https://evil.example/a.png','iframe','inline script','script from https://evil.example/a.js','eval','new Function','setTimeout string','fetch to https://evil.example/x'])assert.ok(v.includes(k),'the watcher catches '+k+' ('+v.join(' | ')+')');
  assert.equal(v.length,12,'and nothing allowed: '+v.join(' | '));dom.window.close()}

 // ترويسات الصفحة: ترويسات /admin وCSP على الدخول والأقسام (القرار 5)
 for(const p of ['/app/admin','/app/admin/login','/app/admin/payments']){const r=await fetch(base+p);await r.text();assert.equal(r.headers.get('content-security-policy'),CSP,p);assert.equal(r.headers.get('x-frame-options'),'DENY',p);assert.equal(r.headers.get('cache-control'),'no-store',p);assert.equal(r.headers.get('referrer-policy'),'no-referrer',p)}

 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const pages=[];
 // يفتح مساراً تحت /app/admin بجلسة مبدئية في sessionStorage (اختيارية)، ومعه مراقب CSP. net: يرفض طلبات /admin/api كانقطاع الشبكة.
 const screen=async(p,seed,net=false)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),v=[];vc.on('jsdomError',e=>{if(!/navigation/i.test(e.message))console.error(e)});
  let watch;
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.fetch=(u,o)=>net&&String(u).startsWith('/admin/api')?Promise.reject(new TypeError('Failed to fetch')):fetch(new URL(u,base+'/'),o);
   if(seed){w.sessionStorage.setItem('adm_token',seed.token);w.sessionStorage.setItem('adm_admin',JSON.stringify(seed.admin))}
   watch=cspWatch(w,base,v)}});
  pages.push(dom);
  const w=dom.window,d=w.document,$=s=>d.querySelector(s),text=()=>d.body.textContent;
  const type=(s,val)=>{const el=$(s);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,val);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const submit=()=>click(d.querySelector('button[type=submit]'));
  const alert=()=>$('[role=alert]')&&$('[role=alert]').textContent;
  const csp=label=>{watch.scan();assert.deepEqual(v,[],'CSP ('+label+'): '+v.join(' | '))};
  const nav=()=>[...d.querySelectorAll('nav[aria-label="أقسام المنصة"] a')].map(a=>[a.textContent,a.getAttribute('href')]);
  return {dom,w,d,$,text,type,click,submit,alert,csp,nav}};
 // L4: a code signs in once (platform_admins.totp_step); this script signs the same admins in several times within one 30-second
 // step, so each sign-in first clears the stored step, as if the next step had come
 const fresh=async()=>{await db.prepare('UPDATE platform_admins SET totp_step=0').run()};
 const sessionOf=async(name,a)=>{await fresh();const r=await call('POST','/admin/api/login',{name,password:'admin-pass-123',code:totp(a.totp_secret)});return {token:r.token,admin:r.admin}};

 // 1) بلا جلسة: /app/admin يفتح الدخول؛ الحقول والفحص قبل الإرسال ورسالة الخادم
 let s=await screen('/app/admin');
 assert.ok(await until(()=>s.w.location.pathname==='/app/admin/login'&&s.$('#lc')),'no session: the login');
 assert.equal(s.d.documentElement.dir,'rtl');assert.equal(s.$('h1').textContent,'دخول مدير المنصة');
 assert.equal(s.$('label[for=ln]').textContent,'اسم المدير');assert.equal(s.$('label[for=lp]').textContent,'كلمة المرور');assert.equal(s.$('label[for=lc]').textContent,'رمز التحقق الثنائي (6 أرقام)');
 s.csp('login');
 s.submit();assert.ok(await until(()=>s.alert()==='أكمل اسم المدير وكلمة المرور ورمز التحقق'),'checked before sending');
 s.type('#ln','owner1');s.type('#lp','admin-pass-123');s.type('#lc','12');s.submit();assert.ok(await until(()=>s.alert()==='رمز التحقق 6 أرقام'),'six digits');
 const failedBefore=(await db.prepare("SELECT COUNT(*) c FROM platform_audit WHERE action='admin.login_failed'").get()).c;
 assert.equal(failedBefore,0,'nothing sent before the checks pass');
 s.type('#lc','000000');s.submit();assert.ok(await until(()=>s.alert()==='بيانات الدخول أو رمز التحقق غير صحيحة'),'the server message');
 assert.equal(s.w.sessionStorage.getItem('adm_token'),null,'no session on a failure');s.csp('login failed');

 // 2) الدخول: الجلسة في sessionStorage وحده، ثم الرئيسية بأقسام المالك الثمانية
 s.type('#lc',totp(owner.totp_secret));s.submit();
 assert.ok(await until(()=>s.w.location.pathname==='/app/admin'&&s.$('nav[aria-label="أقسام المنصة"]')),'signed in: the home of the panel');
 assert.ok(s.w.sessionStorage.getItem('adm_token'));assert.deepEqual(JSON.parse(s.w.sessionStorage.getItem('adm_admin')),{id:owner.id,name:'owner1',role:'owner'});
 assert.equal(s.w.localStorage.length,0,'nothing in localStorage (no dhahab_client_v1, no admin key)');
 assert.deepEqual(s.nav(),[['الرئيسية','/app/admin'],['المشتركون','/app/admin/subs'],['التحليلات','/app/admin/analytics'],['رسائل المنصة','/app/admin/messages'],['الباقات','/app/admin/plans'],['الكوبونات','/app/admin/coupons'],['الإعدادات','/app/admin/settings'],['المدفوعات','/app/admin/payments'],['المستندات القانونية','/app/admin/legal'],['المديرون','/app/admin/admins'],['النسخ الاحتياطي','/app/admin/backups'],['سجل التدقيق','/app/admin/audit']]);
 assert.equal(s.d.querySelector('nav[aria-label="أقسام المنصة"] a[aria-current=page]').textContent,'الرئيسية');
 assert.ok(s.text().includes('owner1 · مالك'),'the admin and the role');assert.equal(s.$('h1').textContent,'الرئيسية');
 assert.equal((await db.prepare("SELECT COUNT(*) c FROM platform_audit WHERE action='admin.login'").get()).c,1,'one admin.login');
 s.csp('home');
 // قسم من القائمة: اسمه والقسم نفسه، بلا إشارة إلى اللوحة الحالية (M3.8.5)
 s.click([...s.d.querySelectorAll('nav[aria-label="أقسام المنصة"] a')].find(a=>a.textContent==='المديرون')); // M3.8.5: كل الأقسام هنا
 assert.ok(await until(()=>s.w.location.pathname==='/app/admin/admins'&&s.$('h1').textContent==='المديرون'),'to a section');
 assert.equal(s.d.querySelector('nav[aria-label="أقسام المنصة"] a[aria-current=page]').textContent,'المديرون');
 assert.ok(await until(()=>s.$('form[aria-label="إضافة مدير"]')),'the section itself');assert.ok(!s.text().includes('فتح اللوحة الحالية'),'no pointer to the old panel');
 s.csp('section');
 // M1: حجم القاعدة على الرئيسية لمالك المنصة: تحت 80% لا تنبيه، ومن 95% تنبيه الامتلاء بنصّه المعتمد (والخادم في العملية نفسها، فيقرأ DB_SIZE_LIMIT_MB الآن)
 const home=()=>s.click([...s.d.querySelectorAll('nav[aria-label="أقسام المنصة"] a')].find(a=>a.textContent==='الرئيسية'));
 home();assert.ok(await until(()=>s.w.location.pathname==='/app/admin'&&s.$('h1').textContent==='الرئيسية'&&!/تحميل/.test(s.$('main').textContent)),'home again');await wait(200);
 assert.ok(!/قاعدة البيانات/.test(s.$('main').textContent),'no size alert under 80%');
 const lim0=process.env.DB_SIZE_LIMIT_MB;process.env.DB_SIZE_LIMIT_MB=String(1/1024);// 1 KB: an in-memory database is well over it
 s.click([...s.d.querySelectorAll('nav[aria-label="أقسام المنصة"] a')].find(a=>a.textContent==='المديرون'));assert.ok(await until(()=>s.$('h1').textContent==='المديرون'));home();
 assert.ok(await until(()=>[...s.d.querySelectorAll('main [role=alert]')].some(x=>/^قاعدة البيانات شبه ممتلئة: [\d.]+% من حدّ الاستضافة \(\d+ MB من 0 MB\)\. عند امتلائها قد تتوقف المحلات عن حفظ المبيعات، فالترقية الآن\.$/.test(x.textContent))),'the 95% alert, as approved');
 if(lim0===undefined)delete process.env.DB_SIZE_LIMIT_MB;else process.env.DB_SIZE_LIMIT_MB=lim0;
 s.click([...s.d.querySelectorAll('nav[aria-label="أقسام المنصة"] a')].find(a=>a.textContent==='المديرون'));assert.ok(await until(()=>s.$('h1').textContent==='المديرون'));
 // الهاتف: زر «القائمة» يفتح الأقسام ويغلقها
 const menu=s.$('button[aria-label="القائمة"]');assert.equal(menu.getAttribute('aria-expanded'),'false');assert.equal(s.$('#adm_menu'),null);
 s.click(menu);assert.ok(await until(()=>s.$('#adm_menu')&&menu.getAttribute('aria-expanded')==='true'),'the phone menu opens');
 assert.equal(s.$('#adm_menu').querySelectorAll('a').length,12);s.click(menu);assert.ok(await until(()=>!s.$('#adm_menu')),'and closes');
 s.csp('menu');
 // «خروج»: يمحو المفتاحين وحدهما ويفتح الدخول
 s.w.sessionStorage.setItem('other','x');
 const side=s.d.querySelector('nav.md\\:flex');assert.ok(side&&[...side.querySelectorAll('button')].some(b=>b.textContent==='خروج'),'U5 n5: «خروج» at the foot of the side menu');
 s.click(menu);assert.ok(await until(()=>s.$('#adm_menu')&&[...s.$('#adm_menu').querySelectorAll('button')].some(b=>b.textContent==='خروج')),'and at the end of the phone menu');s.click(menu);
 s.click([...s.d.querySelectorAll('button')].find(b=>b.textContent==='خروج'));
 assert.ok(await until(()=>s.w.location.pathname==='/app/admin/login'&&s.$('#lc')),'logged out: the login');
 assert.equal(s.w.sessionStorage.getItem('adm_token'),null);assert.equal(s.w.sessionStorage.getItem('adm_admin'),null);assert.equal(s.w.sessionStorage.getItem('other'),'x','other keys stay');
 s.csp('logout');

 // 3) المالية والدعم: الأقسام بأدوارهما، والقسم الذي ليس للدور
 const fs1=await sessionOf('fin1',fin),ss=await sessionOf('sup1',sup);
 s=await screen('/app/admin/admins',fs1);
 assert.ok(await until(()=>s.$('h1')&&s.$('h1').textContent==='المديرون'),'finance opens the admins path');
 assert.deepEqual(s.nav().map(x=>x[0]),['الرئيسية','المشتركون','التحليلات','رسائل المنصة','الباقات','الكوبونات','الإعدادات','المدفوعات','المستندات القانونية','سجل التدقيق']);
 assert.equal(s.$('main [role=status]').textContent,'هذا القسم ليس لدورك.');assert.ok(s.text().includes('fin1 · مالية'));s.csp('finance');
 s=await screen('/app/admin/audit',ss);
 assert.ok(await until(()=>s.$('h1')&&s.$('h1').textContent==='سجل التدقيق'));
 assert.deepEqual(s.nav().map(x=>x[0]),['الرئيسية','المشتركون','التحليلات','رسائل المنصة','الباقات','الكوبونات','الإعدادات','المستندات القانونية']);
 assert.equal(s.$('main [role=status]').textContent,'هذا القسم ليس لدورك.');s.csp('support');
 s=await screen('/app/admin/payments',ss);assert.ok(await until(()=>s.$('main [role=status]')&&s.$('main [role=status]').textContent==='هذا القسم ليس لدورك.'),'support: no payments');
 // مسار غير معروف، والدخول وهناك جلسة
 s=await screen('/app/admin/zzz',ss);assert.ok(await until(()=>s.$('h1')&&s.$('h1').textContent==='الصفحة غير موجودة'),'an unknown path');
 s=await screen('/app/admin/login',ss);assert.ok(await until(()=>s.w.location.pathname==='/app/admin'&&s.$('nav[aria-label="أقسام المنصة"]')),'signed in: the login goes home');s.csp('login with a session');

 // 4) جلسة انتهت: /me يرد 401، فتُمحى ويفتح الدخول برسالتها
 s=await screen('/app/admin/subs',{token:'bad.token',admin:{id:owner.id,name:'owner1',role:'owner'}});
 assert.ok(await until(()=>s.w.location.pathname==='/app/admin/login'&&s.text().includes('انتهت الجلسة — سجّل الدخول من جديد')),'expired: the login with the message');
 assert.equal(s.w.sessionStorage.getItem('adm_token'),null);s.csp('expired');
 // والرسالة مرة واحدة: بعد دخول جديد ثم «خروج» لا تعود
 await fresh(); s.type('#ln','owner1');s.type('#lp','admin-pass-123');s.type('#lc',totp(owner.totp_secret));s.submit();
 assert.ok(await until(()=>s.w.location.pathname==='/app/admin'&&s.$('nav[aria-label="أقسام المنصة"]')),'signed in again');
 s.click([...s.d.querySelectorAll('button')].find(b=>b.textContent==='خروج'));
 assert.ok(await until(()=>s.w.location.pathname==='/app/admin/login'&&s.$('#lc')),'logged out');await wait(100);
 assert.ok(!s.text().includes('انتهت الجلسة'),'the expired notice is shown once');
 // معطَّل بعد الدخول: الخادم يرفض الرمز
 const os1=await sessionOf('owner1',owner);await db.prepare('UPDATE platform_admins SET active=0 WHERE id=?').run(sup.id);
 s=await screen('/app/admin',ss);assert.ok(await until(()=>s.w.location.pathname==='/app/admin/login'),'a disabled admin is signed out');
 await db.prepare('UPDATE platform_admins SET active=1 WHERE id=?').run(sup.id);

 // 5) دون اتصال: الإطار وتنبيه واحد
 s=await screen('/app/admin',os1,true);
 assert.ok(await until(()=>s.text().includes('لوحة المنصة تحتاج اتصالاً بالخادم.')),'offline: one notice');
 assert.equal(s.w.location.pathname,'/app/admin');assert.ok(s.w.sessionStorage.getItem('adm_token'),'the session stays');s.csp('offline');

 // 6) القفل بعد خمس محاولات خاطئة: رسالة الخادم كما هي
 s=await screen('/app/admin/login');assert.ok(await until(()=>s.$('#lc')));
 s.type('#ln','owner1');s.type('#lp','wrong-pass-1');s.type('#lc','111111');
 const failed=async()=>(await db.prepare("SELECT COUNT(*) c FROM platform_audit WHERE action='admin.login_failed'").get()).c;
 for(let i=0;i<5;i++){const n=await failed();s.submit();assert.ok(await until(async()=>await failed()===n+1&&!s.$('button[type=submit]').disabled),'failure '+(i+1))}
 assert.equal(s.alert(),'بيانات الدخول أو رمز التحقق غير صحيحة');
 s.submit();assert.ok(await until(()=>s.alert()==='محاولات كثيرة، انتظر دقيقة'),'locked after five');s.csp('locked');

 // البناء الحقيقي (إن بُني، كما في CI قبل e2e): CSS ملف من الأصل لا عنصر style، والصفحة بلا سكربت مضمّن
 const real=path.join(__dirname,'..','web','dist','index.html');
 if(fs.existsSync(real)){const h=fs.readFileSync(real,'utf8');assert.match(h,/<link rel="stylesheet" crossorigin href="\/app\/assets\/[\w-]+\.css">/,'the real build links its CSS');
  for(const m of h.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){assert.match(m[1],/src="\/app\/assets\//);assert.equal(m[2].trim(),'')}}
 for(const p of pages)p.window.close();
 srv.close();console.log('app-admin OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
