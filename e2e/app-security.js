// M3.1.3 (خطة M3.1): شاشة التحقق الثنائي (/app/security) في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/ (تفشل إن غابت).
// يثبت: بلا دخول يفتح الدخول (هيكل التطبيق منذ M3.2.0)، والحالة من الخادم، والإعداد بالمفتاح ورابط otpauth ثم التفعيل برمز (والخاطئ يُرفض)، وأن الدخول صار
// يطلب الرمز، والإيقاف بكلمة المرور ورمز التحقق الحالي منذ FX.1 (والخاطئ منهما يُرفض)، وكتابة totp في التخزين المشترك، وحساب Google بلا كلمة مرور يُنبَّه ولا يُعرض له
// الإيقاف، ورابط «جرّب الشاشة الجديدة» في إعدادات الواجهة القديمة.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e'),CLIENT='e2e-client.apps.googleusercontent.com';
const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),jwk={...publicKey.export({format:'jwk'}),kid:'k1',alg:'RS256',use:'sig'};
const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const gTok=sub=>{const now=Math.floor(Date.now()/1000),h=b64({alg:'RS256',kid:'k1',typ:'JWT'}),p=b64({iss:'https://accounts.google.com',aud:CLIENT,sub,email:sub+'@example.com',email_verified:true,name:'ليلى',iat:now,exp:now+3600});
 return h+'.'+p+'.'+crypto.sign('RSA-SHA256',Buffer.from(h+'.'+p),privateKey).toString('base64url')};
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST,googleClientId:CLIENT,googleFetch:async()=>({ok:true,headers:new Headers({'cache-control':'max-age=3600'}),json:async()=>({keys:[jwk]})})}));
 await new Promise(r=>srv.listen(0,r));const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const seedFor=r=>{const s=mem();C.applyLogin(s,r);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async seed=>{
  const html=(await (await fetch(base+'/app/security')).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+'/app/security',runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.fetch=(u,o)=>fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});if(seed)w.localStorage.setItem(C.KEY,seed);
   Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async t=>{w.__copied=t}}})}});
  const w=dom.window,d=w.document,$=s=>d.querySelector(s);assert.ok(await until(()=>$('h1')),'rendered');
  const type=(s,v)=>{const el=$(s);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const btn=t=>[...d.querySelectorAll('button')].find(b=>b.textContent===t);
  const text=()=>d.body.textContent,alert=()=>($('[role=alert]')||{}).textContent,ok=()=>([...d.querySelectorAll('main [role=status]')].pop()||{}).textContent;
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,type,click,btn,text,alert,ok,stored}};

 // 1) بلا دخول: هيكل التطبيق (منذ M3.2.0) يفتح الدخول
 let s=await screen();assert.ok(await until(()=>s.w.location.pathname==='/app/login'&&s.$('#lp')),'redirected to login');
 assert.equal(s.btn('تفعيل'),undefined);s.w.close();

 // 2) التفعيل
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات النور',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 s=await screen(seedFor(r));
 assert.ok(await until(()=>s.btn('تفعيل')),'off: enable button');assert.ok(/غير مفعَّل/.test(s.text()));
 s.click(s.btn('تفعيل'));assert.ok(await until(()=>s.$('#tsec')),'the setup key');
 const secret=s.$('#tsec').textContent;assert.match(secret,/^[A-Z2-7]{32}$/);assert.equal(s.$('#tsec').getAttribute('dir'),'ltr');
 const uri=[...s.d.querySelectorAll('a')].find(a=>a.textContent==='فتح في تطبيق المصادقة').getAttribute('href');
 assert.ok(uri.startsWith('otpauth://totp/Dhahab:')&&uri.includes('secret='+secret),'the otpauth link');
 assert.ok(await until(()=>s.d.activeElement===s.$('#tcode')),'focus on the code');
 s.click(s.btn('نسخ المفتاح'));assert.ok(await until(()=>s.w.__copied===secret&&s.btn('نُسخ ✓')),'copied');
 s.type('#tcode','000000');s.click(s.btn('تأكيد وتفعيل'));assert.ok(await until(()=>/الرمز غير صحيح/.test(s.alert()||'')),'a wrong code');
 s.type('#tcode',totp(secret));s.click(s.btn('تأكيد وتفعيل'));
 assert.ok(await until(()=>s.ok()==='تم تفعيل التحقق الثنائي'),'enabled');assert.ok(/مفعَّل ✓/.test(s.text()));
 assert.equal(s.stored().totp,true,'written to the shared storage');
 assert.equal((await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'})).error,'TOTP_REQUIRED','login now asks for the code');
 // 3) الإيقاف
 s.click(s.btn('إيقاف'));assert.ok(await until(()=>s.$('#tpw')),'password field');
 s.click(s.btn('تأكيد الإيقاف'));assert.ok(await until(()=>s.alert()==='أدخل كلمة المرور لإيقاف التحقق الثنائي'),'checked before sending');
 s.type('#tpw','wrong-pass-1');s.click(s.btn('تأكيد الإيقاف'));assert.ok(await until(()=>s.alert()==='أدخل رمز التحقق الثنائي الحالي لإيقافه'),'the code checked before sending');
 assert.equal(s.$('#toff').getAttribute('autocomplete'),'one-time-code');
 s.type('#toff',totp(secret));s.click(s.btn('تأكيد الإيقاف'));assert.ok(await until(()=>/كلمة المرور غير صحيحة/.test(s.alert()||'')),'a wrong password');
 s.type('#tpw','owner-pass-1');s.type('#toff','000000');s.click(s.btn('تأكيد الإيقاف'));assert.ok(await until(()=>/رمز التحقق غير صحيح/.test(s.alert()||'')),'a wrong code (FX.1)');
 assert.equal((await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'})).error,'TOTP_REQUIRED','still on');
 s.type('#toff',totp(secret));s.click(s.btn('تأكيد الإيقاف'));
 assert.ok(await until(()=>s.ok()==='أُوقف التحقق الثنائي'),'disabled');assert.ok(s.btn('تفعيل'),'enable again');
 assert.equal(s.stored().totp,false);assert.ok((await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'})).token,'login without a code again');
 s.w.close();
 // الحالة من الخادم لا من التخزين: مفعَّل على الخادم ومكتوب خطأً في التخزين
 const r2=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'}),{secret:sec2}=await call('POST','/auth/totp/setup',{},r2.token);
 await call('POST','/auth/totp/enable',{code:totp(sec2)},r2.token);
 const stale=JSON.parse(seedFor(r2));stale.totp=false;s=await screen(JSON.stringify(stale));
 assert.ok(await until(()=>s.btn('إيقاف')),'on, from the server');assert.ok(await until(()=>s.stored().totp===true),'and written');s.w.close();

 // 4) حساب Google بلا كلمة مرور: تنبيه بلا نموذج إيقاف
 const g=await call('POST','/auth/google/register',{credential:gTok('g-sec'),store_name:'متجر قوقل'}),{secret:gs}=await call('POST','/auth/totp/setup',{},g.token);
 await call('POST','/auth/totp/enable',{code:totp(gs)},g.token);
 s=await screen(seedFor(g));assert.ok(await until(()=>/حسابك بلا كلمة مرور/.test(s.text())),'no password: told to set one');
 assert.equal(s.btn('إيقاف'),undefined,'no disable button');s.w.close();

 console.log('APP SECURITY OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
