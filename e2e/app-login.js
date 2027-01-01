// M3.1.1 (خطة M3.1): شاشة الدخول الجديدة (/app/login) في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/ (تفشل إن غابت).
// يثبت: الحقول والتحقق قبل الإرسال وإظهار كلمة المرور ورسالة الخادم، والدخول يكتب ما يكتبه finishLogin فتفتح الواجهة القديمة داخلةً،
// وتذكّر آخر متجر ومستخدم (بطاقة و«تغيير»)، وتنبيه العمليات غير المرسلة ثم إرسال عمليات المتجر وحدها بعد الدخول، والرمز الثنائي خطوةً
// ثانية، وGoogle (زر Google وهمي بدل سكربته) واختيار المتجر حين يرتبط الحساب بمتجرين، ورابط «جرّب الدخول الجديد» في القديمة حين يوجد البناء.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),C=require('../web/src/client/index.ts');
const {cspWatch}=require('./csp-watch.js'),CSPV=[]; // M4.1.3: CSP التطبيق (APP_CSP)، كل نافذة تُراقَب، ولا خرق في آخر الملف
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e'),CLIENT='e2e-client.apps.googleusercontent.com';
const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),jwk={...publicKey.export({format:'jwk'}),kid:'k1',alg:'RS256',use:'sig'};
const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const gTok=sub=>{const now=Math.floor(Date.now()/1000),h=b64({alg:'RS256',kid:'k1',typ:'JWT'}),p=b64({iss:'https://accounts.google.com',aud:CLIENT,sub,email:sub+'@example.com',email_verified:true,name:'ليلى',iat:now,exp:now+3600});
 return h+'.'+p+'.'+crypto.sign('RSA-SHA256',Buffer.from(h+'.'+p),privateKey).toString('base64url')};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),opts={webDir:DIST,googleClientId:CLIENT,googleFetch:async()=>({ok:true,headers:new Headers({'cache-control':'max-age=3600'}),json:async()=>({keys:[jwk]})})};
 const srv=http.createServer(createApp(db,opts));await new Promise(r=>srv.listen(0,r));const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات النور',name:'أحمد',password:'owner-pass-1',accept_legal:true})).store_id;
 const B=(await call('POST','/auth/register',{store_name:'متجر الثنائي',name:'سارة',password:'owner-pass-2',accept_legal:true})).store_id;
 const tb=(await call('POST','/auth/login',{store_id:B,name:'سارة',password:'owner-pass-2'})).token,{secret}=await call('POST','/auth/totp/setup',{},tb);
 assert.equal((await call('POST','/auth/totp/enable',{code:totp(secret)},tb)).ok,true,'2FA on for B');
 const G1=(await call('POST','/auth/google/register',{credential:gTok('g-two'),store_name:'متجر قوقل 1',accept_legal:true})).store_id;
 const G2=(await call('POST','/auth/google/register',{credential:gTok('g-two'),store_name:'متجر قوقل 2',accept_legal:true})).store_id;
 assert.ok(G1&&G2&&G1!==G2,'one Google account in two stores');

 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 // يفتح /app/login بتخزين مبدئي وزر Google وهمي، ويسجّل محاولة الانتقال إلى / (jsdom لا ينفّذ الانتقال بين الصفحات)
 const screen=async seed=>{
  const html=(await (await fetch(base+'/app/login')).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),nav=[];vc.on('jsdomError',e=>{if(/navigation/i.test(e.message))nav.push(e.message);else console.error(e)});
  const dom=new JSDOM(html,{url:base+'/app/login',runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.fetch=(u,o)=>fetch(new URL(u,base+'/'),o); // jsdom بلا fetch
   if(seed)w.localStorage.setItem(C.KEY,seed);
   w.google={accounts:{id:{initialize(o){w.__gcb=o.callback},renderButton(el){const b=w.document.createElement('button');b.type='button';b.id='gfake';b.textContent='Google';b.onclick=()=>w.__gcb({credential:w.__cred});el.appendChild(b)}}}};w.__csp=cspWatch(w,base,CSPV,{google:true})}});
  const w=dom.window,d=w.document;assert.ok(await until(()=>d.querySelector('#lp')),'login screen rendered');w.__csp.scan();
  const $=s=>d.querySelector(s),text=()=>d.body.textContent;
  const type=(s,v)=>{const el=$(s);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const submit=()=>click([...d.querySelectorAll('button[type=submit]')][0]);
  const alert=()=>$('[role=alert]')&&$('[role=alert]').textContent;
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY)||'null');
  return {dom,w,d,$,text,type,click,submit,alert,stored,nav}};

 // 1) جهاز جديد: الحقول، والتحقق قبل الإرسال، وإظهار كلمة المرور، ورسالة الخادم، ثم الدخول
 let s=await screen();
 assert.equal(s.d.documentElement.dir,'rtl');assert.equal(s.$('h1').textContent,'تسجيل الدخول');
 assert.ok(s.$('#ls')&&s.$('#ln'),'store and user fields');assert.ok(!s.text().includes('تغيير'),'no remembered card');
 assert.ok(!s.text().includes('لم تُرسل بعد'),'no pending warning');
 assert.equal([...s.d.querySelectorAll('a')].find(a=>a.textContent==='متجر جديد').getAttribute('href'),'/app/register');
 assert.ok(await until(()=>s.$('#gfake')),'Google button when /auth/config has a client id');
 assert.equal(s.$('label[for=lp]').textContent,'كلمة المرور');
 s.submit();assert.ok(await until(()=>s.alert()==='أكمل اسم المتجر واسم المستخدم وكلمة المرور'),'checked before sending');
 const eye=s.$('button[aria-controls=lp]');assert.equal(s.$('#lp').type,'password');assert.equal(eye.getAttribute('aria-label'),'إظهار كلمة المرور');
 s.click(eye);assert.ok(await until(()=>s.$('#lp').type==='text'&&eye.getAttribute('aria-pressed')==='true'),'show password');s.click(eye);
 assert.ok(await until(()=>s.$('#lp').type==='password'&&eye.getAttribute('aria-pressed')==='false'),'and hide it again');
 s.type('#ls','مجوهرات النور');s.type('#ln','أحمد');s.submit();
 await wait(400);assert.equal(s.alert(),'أكمل اسم المتجر واسم المستخدم وكلمة المرور','no password: still checked before sending (no server reply replaced it)');
 s.type('#lp','wrong-pass-1');s.submit();
 assert.ok(await until(()=>/بيانات الدخول غير صحيحة/.test(s.alert()||'')),'the server\'s message');
 assert.equal(s.$('#lp').getAttribute('aria-invalid'),null);assert.equal(s.stored(),null,'a failed login writes nothing');
 s.type('#lp','owner-pass-1');s.submit();
 assert.ok(await until(()=>s.w.location.pathname==='/app/'&&!s.nav.length),'goes to the app after login');
 let st=s.stored();
 assert.deepEqual([st.auth.store_id,st.auth.user.name,st.auth.user.role,st.sid,st.lastStore,st.lastUser,st.expired],[A,'أحمد','owner',A,'مجوهرات النور','أحمد',0]);
 const afterLogin=JSON.stringify(st);s.w.close();
 // وجلستها صالحة على الخادم
 assert.equal((await fetch(base+'/state',{headers:{authorization:'Bearer '+st.auth.token}})).status,200,'its session is valid on the server');

 // 2) جهاز يتذكّر المتجر والمستخدم، وعليه عمليات غير مرسلة: البطاقة و«تغيير»، والتنبيه، ثم الإرسال لعمليات المتجر وحدها
 const seed=JSON.parse(afterLogin);seed.auth=null;
 const P=[crypto.randomUUID(),crypto.randomUUID()],PX=crypto.randomUUID();
 seed.outbox=[1,2].map(i=>({op_id:P[i-1],type:'price.set',payload:{prices:{18:100000+i,21:120000+i,24:140000+i}},t:Date.now()+i,sid:A}))
  .concat([{op_id:PX,type:'price.set',payload:{prices:{21:1}},t:Date.now(),sid:'S-other'}]);
 s=await screen(JSON.stringify(seed));
 assert.ok(s.text().includes('مجوهرات النور')&&s.$('button[type=button]')&&[...s.d.querySelectorAll('button')].some(b=>b.textContent==='تغيير'),'remembered card');
 assert.equal(s.$('#ls').value,'مجوهرات النور');assert.equal(s.$('#ln').value,'أحمد');
 assert.ok(/على هذا الجهاز 3 عملية لم تُرسل بعد/.test(s.text()),'pending warning');
 s.click([...s.d.querySelectorAll('button')].find(b=>b.textContent==='تغيير'));
 assert.ok(await until(()=>![...s.d.querySelectorAll('button')].some(b=>b.textContent==='تغيير')),'change shows the fields');
 s.type('#lp','owner-pass-1');s.submit();assert.ok(await until(()=>s.w.location.pathname==='/app/'&&!s.nav.length),'logged in');
 st=s.stored();assert.deepEqual(st.outbox.map(x=>x.op_id),[PX],'this store\'s operations were sent, the other store\'s wait');
 const state=await (await fetch(base+'/state',{headers:{authorization:'Bearer '+st.auth.token}})).json();
 assert.equal(state.prices['21'],120002,'the server applied them in order');
 assert.equal(st.sl.filter(x=>x.status==='applied').length,2);s.w.close();
 // 2ب) M4.1.1b: «حذف العمليات المعلّقة» كما discardPending في القديمة: التأكيد بنصه وعدد العمليات، و«إلغاء» لا يحذف شيئاً
 const seed2=JSON.parse(afterLogin);seed2.auth=null;seed2.outbox=seed.outbox;seed2.invL=[{id:'loc-1'}];seed2.auL=[{t:1}];
 s=await screen(JSON.stringify(seed2));const asked=[];let yes=false;s.w.confirm=q=>{asked.push(q);return yes};
 const dropBtn=()=>[...s.d.querySelectorAll('button')].find(b=>b.textContent==='حذف العمليات المعلّقة');
 assert.ok(dropBtn(),'the button with the warning');
 s.click(dropBtn());assert.deepEqual(asked,['سيتم حذف 3 عملية معلّقة نهائياً ولن تُرسل للخادم. هل أنت متأكد؟'],'the old confirmation, word for word');
 assert.equal(s.stored().outbox.length,3,'cancelled: nothing removed');
 yes=true;s.click(dropBtn());assert.ok(await until(()=>/حُذفت العمليات المعلّقة/.test(s.text())),'the note');
 assert.deepEqual([s.stored().outbox,s.stored().invL,s.stored().auL],[[],[],[]],'the queue and the local invoices and audit are emptied');
 assert.ok(!/لم تُرسل بعد/.test(s.text())&&!dropBtn(),'no warning, no button');
 assert.equal(s.stored().lastStore,seed2.lastStore,'the rest stays');s.w.close();

 // 3) الرمز الثنائي خطوةً ثانية
 s=await screen();s.type('#ls',B);s.type('#ln','سارة');s.type('#lp','owner-pass-2');s.submit();
 assert.ok(await until(()=>s.$('#lc')),'the code field appears when the server asks');
 assert.ok(await until(()=>s.d.activeElement===s.$('#lc')),'and takes the focus');
 assert.ok(/رمز التحقق الثنائي/.test(s.text()));assert.equal(s.$('#lc').getAttribute('autocomplete'),'one-time-code');
 s.type('#lc','000000');s.submit();assert.ok(await until(()=>/رمز التحقق غير صحيح/.test(s.alert()||'')),'a wrong code');
 s.type('#lc',totp(secret));s.submit();assert.ok(await until(()=>s.w.location.pathname==='/app/'&&!s.nav.length),'the right code');
 assert.equal(s.stored().auth.store_id,B);assert.equal(s.stored().lastStore,'متجر الثنائي');s.w.close();

 // 4أ) حساب Google غير مرتبط بأي متجر: رسالة الخادم ورابط متجر جديد
 s=await screen();assert.ok(await until(()=>s.$('#gfake')));s.w.__cred=gTok('g-none');s.click(s.$('#gfake'));
 assert.ok(await until(()=>/لا يوجد حساب مرتبط/.test(s.alert()||'')),'NO_ACCOUNT');
 assert.equal([...s.d.querySelectorAll('main a')].find(a=>a.textContent==='إنشاء متجر جديد بحساب Google').getAttribute('href'),'/app/register');s.w.close();
 // 4) Google، وحسابه في متجرين: اختيار المتجر
 s=await screen();assert.ok(await until(()=>s.$('#gfake')));s.w.__cred=gTok('g-two');s.click(s.$('#gfake'));
 assert.ok(await until(()=>s.$('#ch')),'choose a store');assert.equal(s.$('#ch').textContent,'اختر المتجر');
 assert.equal(s.$('#lp'),null,'the form gives way to the choice');
 s.click(s.$('button[aria-label="دخول إلى متجر قوقل 2"]'));assert.ok(await until(()=>s.w.location.pathname==='/app/'&&!s.nav.length),'logged in to the chosen store');
 assert.equal(s.stored().auth.store_id,G2);assert.equal(s.stored().lastStore,'متجر قوقل 2');s.w.close();

 // 4ب) H3: Google لحساب مفعّل له التحقق الثنائي: يطلب الرمز، ثم «دخول» يرسل الرمز مع اعتماد Google نفسه
 {const g=await call('POST','/auth/google/register',{credential:gTok('g-2fa'),store_name:'متجر قوقل الثنائي'}),{secret:gs}=await call('POST','/auth/totp/setup',{},g.token);
  assert.equal((await call('POST','/auth/totp/enable',{code:totp(gs)},g.token)).ok,true);
  s=await screen();assert.ok(await until(()=>s.$('#gfake')));s.w.__cred=gTok('g-2fa');s.click(s.$('#gfake'));
  assert.ok(await until(()=>s.$('#lc')),'asks for the code');assert.ok(/أدخل رمز التحقق الثنائي/.test(s.text()),'the server text');assert.equal(s.$('#lp'),null,'no password field for Google');
  assert.equal(s.w.location.pathname,'/app/login','not signed in without the code');
  s.type('#lc',totp(gs)==='123456'?'654321':'123456');s.submit();assert.ok(await until(()=>/رمز التحقق غير صحيح/.test(s.alert()||'')),'a wrong code');
  s.type('#lc',totp(gs));s.submit();assert.ok(await until(()=>s.w.location.pathname==='/app/'&&!s.nav.length),'signed in with the code');
  assert.equal(s.stored().auth.store_id,g.store_id);s.w.close();}

 // M4.1.3: ترويسة CSP على صفحات التطبيق، والمراقب يسمح بـ Google وحده من خارج الأصل
 const APP_CSP="default-src 'none'; script-src 'self' https://accounts.google.com; style-src 'self' https://accounts.google.com; font-src 'self'; img-src 'self' blob: data:; connect-src 'self' https://accounts.google.com; frame-src https://accounts.google.com; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'";
 for(const p of ['/','/app/login','/app/register']){const x=await fetch(base+p);await x.text();assert.equal(x.headers.get('content-security-policy'),APP_CSP,p)}
 {const v=[],dom=new JSDOM('<!doctype html><body></body>',{url:base+'/app/login',runScripts:'dangerously',beforeParse(w){w.fetch=()=>Promise.resolve({});cspWatch(w,base,v,{google:true})}}),w=dom.window,d=w.document;
  const add=h=>{const x=d.createElement('div');x.innerHTML=h;d.body.appendChild(x)};
  add('<link rel="stylesheet" href="https://accounts.google.com/gsi/style"><iframe src="https://accounts.google.com/gsi/button"></iframe>');const g=d.createElement('script');g.src='https://accounts.google.com/gsi/client';d.body.appendChild(g);w.fetch('https://accounts.google.com/gsi/status');
  add('<iframe src="https://evil.example/f"></iframe><link rel="stylesheet" href="https://evil.example/a.css"><style>b{}</style>');const e=d.createElement('script');e.src='https://evil.example/a.js';d.body.appendChild(e);w.fetch('https://evil.example/x');
  await wait(50);assert.deepEqual(v.sort(),['fetch to https://evil.example/x','iframe','script from https://evil.example/a.js','style element','stylesheet from https://evil.example/a.css'],'Google alone: '+v.join(' | '));dom.window.close()}
 assert.deepEqual(CSPV,[],'CSP: '+CSPV.join(' | '));
 console.log('APP LOGIN OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
