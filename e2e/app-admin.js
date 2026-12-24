// M3.8.1 (خطة M3.8): دخول لوحة مالك المنصة الجديدة (/app/admin/login) وإطارها في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/.
// يثبت: بلا جلسة يُفتح الدخول، والفحص قبل الإرسال، ورسالة الخادم (والقفل بعد خمس محاولات)، والدخول بمدير حقيقي ورمز حقيقي يحفظ
// الجلسة في sessionStorage وحده (adm_token وadm_admin) ثم الرئيسية، والأقسام بأدوار NAV للمالك والمالية والدعم، والقسم الذي ليس للدور،
// والمسار غير المعروف، والهاتف وزر «القائمة»، وانتهاء الجلسة (401 من /me) برسالتها، ودون اتصال تنبيه واحد، و«خروج»، وترويسات الصفحة.
// وCSP (طلب المنسّق على #275): jsdom لا يطبّقها، فيراقب cspWatch كل ما تمنعه لو حدث (سكربت مضمّن أو من أصل آخر، وعنصر style، وسمة حدث
// مضمّنة، ورابط بمخطط javascript، وeval وnew Function وسلسلة في setTimeout، وصورة أو نمط أو طلب من أصل غير مسموح) على كل حالة،
// ويُثبت أولاً أنه يلتقط كل نوع. وتجربة متصفح حقيقي (حدث securitypolicyviolation) تبقى قبل الإطلاق.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,ResourceLoader,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),A=require('../admin');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const CSP="default-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' blob: data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";

// مراقب CSP: يسجّل في v كل ما تمنعه CSP أعلاه لو كان المتصفح يطبّقها. origin أصل الصفحة.
function cspWatch(w,origin,v){
 const okSrc=(u,extra=[])=>{try{const x=new URL(u,origin);return x.origin===origin||extra.some(e=>e.endsWith(':')?x.protocol===e:x.origin===e)}catch{return false}};
 let bundleCss=null;
 const seen=new WeakMap(),put=(el,r)=>{const k=seen.get(el)||new Set();if(!k.has(r)){k.add(r);seen.set(el,k);v.push(r)}};
 const check=el=>{
  if(el.nodeType!==1)return;
  const t=el.tagName.toLowerCase(),push=r=>put(el,r);
  for(const a of el.getAttributeNames())if(/^on/i.test(a))push('handler '+t+' '+a);
  for(const a of ['href','src','action','formaction'])if(/^\s*javascript:/i.test(el.getAttribute(a)||''))push('javascript: '+t);
  if(t==='script'){const s=el.getAttribute('src');if(!s)push('inline script');else if(!okSrc(s))push('script from '+s)}
  // نسخة الاختبار (iife) تضع CSS البناء في عنصر style واحد في head أول ما تعمل، والبناء الحقيقي يربطه ملفاً (/app/assets/*.css، يفحصه
  // آخر هذا الملف). فهذا العنصر وحده مستثنى: الأول، في head، ونصه CSS ‏Tailwind.
  if(t==='style'){if(!bundleCss&&el.parentNode===w.document.head&&/^\/\*! tailwindcss v/.test(el.textContent||'')){bundleCss=el;return}if(el!==bundleCss)push('style element')}
  if(t==='link'&&/stylesheet/i.test(el.getAttribute('rel')||'')&&!okSrc(el.getAttribute('href'),['https://fonts.googleapis.com']))push('stylesheet from '+el.getAttribute('href'));
  if(t==='img'&&el.getAttribute('src')&&!okSrc(el.getAttribute('src'),['blob:','data:']))push('image from '+el.getAttribute('src'));
  if(['iframe','object','embed','base'].includes(t))push(t);
  for(const c of el.children)check(c)};
 new w.MutationObserver(ms=>{for(const m of ms){if(m.type==='attributes')check(m.target);for(const n of m.addedNodes)check(n)}}).observe(w.document,{subtree:true,childList:true,attributes:true});
 const ev=w.eval;w.eval=function(...a){v.push('eval');return ev.apply(this,a)};
 const F=w.Function;w.Function=function(...a){v.push('new Function');return F(...a)};
 const st=w.setTimeout;w.setTimeout=function(f,...a){if(typeof f==='string')v.push('setTimeout string');return st.call(this,f,...a)};
 const fe=w.fetch;w.fetch=function(u,o){if(!okSrc(String(u)))v.push('fetch to '+u);return fe.call(this,u,o)};
 return {scan:()=>check(w.document.documentElement)}}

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
  const ok=d.createElement('div');ok.innerHTML='<img src="blob:x"><img src="data:image/png;base64,AA=="><link rel="stylesheet" href="https://fonts.googleapis.com/css2?f=1"><a href="/app/admin">x</a><script src="/app/assets/a.js"></script>';d.body.appendChild(ok);
  await wait(50);
  for(const k of ['handler b onclick','javascript: a','style element','stylesheet from https://evil.example/a.css','image from https://evil.example/a.png','iframe','inline script','script from https://evil.example/a.js','eval','new Function','setTimeout string','fetch to https://evil.example/x'])assert.ok(v.includes(k),'the watcher catches '+k+' ('+v.join(' | ')+')');
  assert.equal(v.length,12,'and nothing allowed: '+v.join(' | '));dom.window.close()}

 // ترويسات الصفحة: ترويسات /admin وCSP على الدخول والأقسام (القرار 5)
 for(const p of ['/app/admin','/app/admin/login','/app/admin/payments']){const r=await fetch(base+p);await r.text();assert.equal(r.headers.get('content-security-policy'),CSP,p);assert.equal(r.headers.get('x-frame-options'),'DENY',p);assert.equal(r.headers.get('cache-control'),'no-store',p);assert.equal(r.headers.get('referrer-policy'),'no-referrer',p)}

 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const pages=[];
 // يفتح مساراً تحت /app/admin بجلسة مبدئية في sessionStorage (اختيارية)، ومعه مراقب CSP. net: يرفض طلبات /admin/api كانقطاع الشبكة.
 const screen=async(p,seed,net=false)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),v=[];vc.on('jsdomError',e=>{if(!/navigation/i.test(e.message))console.error(e)});
  let watch;
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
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
 const sessionOf=async(name,a)=>{const r=await call('POST','/admin/api/login',{name,password:'admin-pass-123',code:totp(a.totp_secret)});return {token:r.token,admin:r.admin}};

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
 assert.deepEqual(s.nav(),[['الرئيسية','/app/admin'],['المشتركون','/app/admin/subs'],['الباقات','/app/admin/plans'],['الإعدادات','/app/admin/settings'],['المدفوعات','/app/admin/payments'],['المستندات القانونية','/app/admin/legal'],['المديرون','/app/admin/admins'],['سجل التدقيق','/app/admin/audit']]);
 assert.equal(s.d.querySelector('nav[aria-label="أقسام المنصة"] a[aria-current=page]').textContent,'الرئيسية');
 assert.ok(s.text().includes('owner1 · مالك'),'the admin and the role');assert.equal(s.$('h1').textContent,'الرئيسية');
 assert.equal((await db.prepare("SELECT COUNT(*) c FROM platform_audit WHERE action='admin.login'").get()).c,1,'one admin.login');
 s.csp('home');
 // قسم لم يُبنَ بعد: اسمه والإشارة إلى اللوحة الحالية
 s.click([...s.d.querySelectorAll('nav[aria-label="أقسام المنصة"] a')].find(a=>a.textContent==='المدفوعات'));
 assert.ok(await until(()=>s.w.location.pathname==='/app/admin/payments'&&s.$('h1').textContent==='المدفوعات'),'to a section');
 assert.equal(s.d.querySelector('nav[aria-label="أقسام المنصة"] a[aria-current=page]').textContent,'المدفوعات');
 assert.ok(s.text().includes('هذا القسم في اللوحة الحالية حتى يكتمل هنا.'));assert.equal([...s.d.querySelectorAll('main a')].find(a=>a.textContent==='فتح اللوحة الحالية').getAttribute('href'),'/admin');
 s.csp('section');
 // الهاتف: زر «القائمة» يفتح الأقسام ويغلقها
 const menu=s.$('button[aria-label="القائمة"]');assert.equal(menu.getAttribute('aria-expanded'),'false');assert.equal(s.$('#adm_menu'),null);
 s.click(menu);assert.ok(await until(()=>s.$('#adm_menu')&&menu.getAttribute('aria-expanded')==='true'),'the phone menu opens');
 assert.equal(s.$('#adm_menu').querySelectorAll('a').length,8);s.click(menu);assert.ok(await until(()=>!s.$('#adm_menu')),'and closes');
 s.csp('menu');
 // «خروج»: يمحو المفتاحين وحدهما ويفتح الدخول
 s.w.sessionStorage.setItem('other','x');
 s.click([...s.d.querySelectorAll('button')].find(b=>b.textContent==='خروج'));
 assert.ok(await until(()=>s.w.location.pathname==='/app/admin/login'&&s.$('#lc')),'logged out: the login');
 assert.equal(s.w.sessionStorage.getItem('adm_token'),null);assert.equal(s.w.sessionStorage.getItem('adm_admin'),null);assert.equal(s.w.sessionStorage.getItem('other'),'x','other keys stay');
 s.csp('logout');

 // 3) المالية والدعم: الأقسام بأدوارهما، والقسم الذي ليس للدور
 const fs1=await sessionOf('fin1',fin),ss=await sessionOf('sup1',sup);
 s=await screen('/app/admin/admins',fs1);
 assert.ok(await until(()=>s.$('h1')&&s.$('h1').textContent==='المديرون'),'finance opens the admins path');
 assert.deepEqual(s.nav().map(x=>x[0]),['الرئيسية','المشتركون','الباقات','الإعدادات','المدفوعات','المستندات القانونية','سجل التدقيق']);
 assert.equal(s.$('main [role=status]').textContent,'هذا القسم ليس لدورك.');assert.ok(s.text().includes('fin1 · مالية'));s.csp('finance');
 s=await screen('/app/admin/audit',ss);
 assert.ok(await until(()=>s.$('h1')&&s.$('h1').textContent==='سجل التدقيق'));
 assert.deepEqual(s.nav().map(x=>x[0]),['الرئيسية','المشتركون','الباقات','الإعدادات','المستندات القانونية']);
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
 s.type('#ln','owner1');s.type('#lp','admin-pass-123');s.type('#lc',totp(owner.totp_secret));s.submit();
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
