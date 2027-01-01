// M3.2.5 (خطة M3.2): شاشة حسابي (/app/account) وقفل التطبيق في الهيكل، في jsdom على الخادم الحقيقي بزر Google مزيّف وتوقيع حقيقي
// (كما e2e/app-register.js)، من نسخة الاختبار web/dist-e2e/ (تفشل إن غابت). يثبت: تغيير كلمة المرور برسائلها وبالخادم، وتعيينها لحساب
// Google بلا كلمة مرور، وربط حساب Google، ورمز القفل (التعيين والتغيير والإزالة وبصمته كما pinHash في القديمة)، وقفل الشاشة بعد الخمول
// وفتحها، وأن النشاط يؤخّره، وأن رمزاً عيّنته القديمة يقفل الجديدة، ورابط التحقق الثنائي، وبطاقتها ورابطها في القديمة.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const OLDUI=require('../test-pg/lib/old-ui.cjs'); // M4.1.2: القديمة من نسختها المجمّدة، مرجعاً للمقارنة بعد حذفها
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e'),CLIENT='e2e-client.apps.googleusercontent.com';
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),jwk={...publicKey.export({format:'jwk'}),kid:'k1',alg:'RS256',use:'sig'};
const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const gTok=sub=>{const now=Math.floor(Date.now()/1000),h=b64({alg:'RS256',kid:'k1',typ:'JWT'}),p=b64({iss:'https://accounts.google.com',aud:CLIENT,sub,email:sub+'@example.com',email_verified:true,name:'ليلى',iat:now,exp:now+3600});
 return h+'.'+p+'.'+crypto.sign('RSA-SHA256',Buffer.from(h+'.'+p),privateKey).toString('base64url')};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const opts={webDir:DIST,googleClientId:CLIENT,googleFetch:async()=>({ok:true,headers:new Headers({'cache-control':'max-age=3600'}),json:async()=>({keys:[jwk]})})};
 const db=await open(':memory:'),srv=http.createServer(createApp(db,opts));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الحساب',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(fn)C.update(s,fn);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,at='/app/account',idle,lang)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   if(idle)w.DHAHAB_IDLE_MS=idle;if(lang)w.localStorage.setItem('dhahab_lang',lang);
   w.__pw=[];w.fetch=(u,o)=>{if(String(u).endsWith('/auth/password'))w.__pw.push(JSON.parse(o.body));return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed);
   w.google={accounts:{id:{initialize(o){w.__gcb=o.callback},renderButton(el,o){w.__gtext=o.text;const b=w.document.createElement('button');b.type='button';b.id='gfake';b.textContent='Google';b.onclick=()=>w.__gcb({credential:w.__cred});el.appendChild(b)}}}}}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const btn=t=>[...d.querySelectorAll('button')].find(b=>b.textContent===t);
  const press=async t=>{await wait(60);click(btn(t))};
  const notes=()=>[...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,set,click,btn,press,notes,stored,text:()=>$('main').textContent}};
 const say=async(s,t,why)=>assert.ok(await until(()=>s.notes().includes(t)),why+': '+t);

 // 1) كلمة المرور
 let s=await screen(seedFor(r));assert.ok(await until(()=>/أحمد/.test(s.text())&&s.$('#pw0')),'the account, with the current password field');
 assert.ok(/تغيير كلمة المرور/.test(s.text()));
 await s.press('حفظ كلمة المرور');await say(s,'اكتب كلمة المرور الحالية','no current password');
 s.set('#pw0','owner-pass-1');s.set('#pw1','short7c');s.set('#pw2','short7c');await s.press('حفظ كلمة المرور');await say(s,'كلمة المرور الجديدة 8 أحرف على الأقل','too short');
 s.set('#pw1','new-pass-123');s.set('#pw2','new-pass-124');await s.press('حفظ كلمة المرور');await say(s,'تأكيد كلمة المرور لا يطابق','mismatch');
 assert.equal(s.w.__pw.length,0,'checked before any request: no current, too short, mismatch');
 s.set('#pw0','wrong-pass-1');s.set('#pw2','new-pass-123');await s.press('حفظ كلمة المرور');await say(s,'كلمة المرور الحالية غير صحيحة','the server refuses a wrong current password');
 s.set('#pw0','owner-pass-1');await s.press('حفظ كلمة المرور');await say(s,'تم حفظ كلمة المرور','saved');
 assert.deepEqual([s.$('#pw0').value,s.$('#pw1').value,s.$('#pw2').value],['','',''],'the fields are cleared');
 assert.ok((await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'new-pass-123'})).token,'the new password works');
 // 2) ربط حساب Google
 assert.ok(await until(()=>s.$('#gfake')),'the Google button');assert.equal(s.w.__gtext,'continue_with');
 // H3: الربط بكلمة المرور الحالية
 assert.ok(s.$('#g_pw'),'the password field before linking');assert.equal(s.$('#g_code'),null,'no code field without two-factor');
 s.w.__cred=gTok('g-owner');s.click(s.$('#gfake'));await say(s,'كلمة المرور غير صحيحة','no password, refused by the server');assert.equal(s.stored().me.google,false);
 s.set('#g_pw','new-pass-123');s.w.__cred=gTok('g-owner');s.click(s.$('#gfake'));await say(s,'تم ربط حساب Google: g-owner@example.com','linked');
 assert.ok(await until(()=>/مرتبط ✓/.test(s.text())&&!s.$('#gfake')),'shown as linked');assert.equal(s.stored().me.google,true);assert.equal(s.$('#g_pw').value,'','the password field is cleared');
 assert.ok((await call('POST','/auth/google/login',{credential:gTok('g-owner')})).token,'Google sign-in works');
 // H3: فكّ الربط بكلمة المرور (نصّا الزر والنجاح بموافقة المالك 2027-01-01)
 s.set('#g_pw','wrong-pass-9');await s.press('فكّ الربط');await say(s,'كلمة المرور غير صحيحة','a wrong password does not unlink');assert.equal(s.stored().me.google,true);
 s.set('#g_pw','new-pass-123');await s.press('فكّ الربط');await say(s,'تم فكّ ربط حساب Google','unlinked');
 assert.ok(await until(()=>s.$('#gfake')&&s.stored().me.google===false),'the Google button again');
 assert.equal((await call('POST','/auth/google/login',{credential:gTok('g-owner')})).error,'NO_ACCOUNT','that Google account no longer signs in');
 // 3) رمز القفل
 s.set('#pin1','12a');await s.press('تعيين الرمز');await say(s,'الرمز 4–8 أرقام','not digits');
 s.set('#pin1','123');await s.press('تعيين الرمز');await say(s,'الرمز 4–8 أرقام','too short');
 s.set('#pin1','');await s.press('تعيين الرمز');await say(s,'الرمز 4–8 أرقام','empty with no pin');
 s.set('#pin1','1234');await s.press('تعيين الرمز');await say(s,'تم تعيين رمز القفل','set');
 const h1234=s.stored().pinh;assert.ok(h1234&&h1234!=='1234','a hash, not the pin');assert.ok(await until(()=>s.$('#pin0')),'now asks for the current pin');
 s.set('#pin0','9999');s.set('#pin1','5678');await s.press('تغيير أو إزالة الرمز');await say(s,'الرمز الحالي غير صحيح','wrong current pin');assert.equal(s.stored().pinh,h1234);
 s.set('#pin0','1234');s.set('#pin1','5678');await s.press('تغيير أو إزالة الرمز');await say(s,'تم تعيين رمز القفل','changed');const h5678=s.stored().pinh;assert.notEqual(h5678,h1234);
 s.set('#pin0','5678');s.set('#pin1','');await s.press('تغيير أو إزالة الرمز');await say(s,'أُزيل القفل','removed');assert.equal(s.stored().pinh,'');
 assert.ok(s.$('a[href="/app/security"]'),'the two-factor link');s.w.close();
 // 4) البصمة كما pinHash في القديمة، ورمز عيّنته القديمة يقفل الجديدة بعد الخمول، والنشاط يؤخّره
 const o=new JSDOM(OLDUI.oldIndex(),{url:base+'/',runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,x)=>fetch(new URL(u,base+'/'),x);w.localStorage.setItem(C.KEY,seedFor(r))}});
 assert.ok(await until(()=>o.window.eval('!!D.auth&&!syncing')),'old app logged in');
 assert.deepEqual([o.window.eval("pinHash('1234')"),o.window.eval("pinHash('5678')")],[h1234,h5678],'the same hash as the old interface');
 o.window.eval("D.pinh=pinHash('2468');save()");const fromOld=o.window.localStorage.getItem(C.KEY);o.window.close();
 s=await screen(fromOld,'/app/settings',400);
 for(let i=0;i<6;i++){await wait(120);s.d.dispatchEvent(new s.w.KeyboardEvent('keydown',{key:'a',bubbles:true}))}
 assert.equal(s.$('[role=dialog]'),null,'activity keeps it open');
 assert.ok(await until(()=>s.$('[role=dialog]'),3000),'locked after idle');assert.ok(/التطبيق مقفل/.test(s.$('[role=dialog]').textContent));
 s.set('#lkp','1111');s.click(s.btn('فتح'));assert.ok(await until(()=>/رمز خاطئ/.test(s.$('[role=dialog]').textContent)&&s.$('#lkp').value===''),'wrong pin');
 s.set('#lkp','2468');s.$('#lkp').dispatchEvent(new s.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
 assert.ok(await until(()=>!s.$('[role=dialog]')),'opened with the pin set in the old interface, by Enter');s.w.close();
 s=await screen(seedFor(r),'/app/settings',200);await wait(700);assert.equal(s.$('[role=dialog]'),null,'no pin: never locked');s.w.close();
 // 5) حساب Google بلا كلمة مرور: تعيينها
 const g=await call('POST','/auth/google/register',{credential:gTok('g-new'),store_name:'متجر قوقل'});
 s=await screen(seedFor(g));assert.ok(await until(()=>/تعيين كلمة مرور لحسابك/.test(s.text())),'set, not change');assert.equal(s.$('#pw0'),null,'no current password field');
 assert.ok(/مرتبط ✓/.test(s.text()));
 s.set('#pw1','google-pass-1');s.set('#pw2','google-pass-1');await s.press('حفظ كلمة المرور');await say(s,'تم حفظ كلمة المرور','set');
 assert.deepStrictEqual(s.w.__pw,[{new:'google-pass-1'}],'no current password is sent for an account without one');
 assert.equal(s.stored().me.has_pw,true,'stored');assert.ok(await until(()=>s.$('#pw0')),'now a change form');
 assert.ok((await call('POST','/auth/login',{store_id:g.store_id,name:g.user.name,password:'google-pass-1'})).token,'the password works');s.w.close();
 // 6) لكل الأدوار: البائع يصل إليها من «الإدارة»
 await call('POST','/users',{name:'بائع',role:'seller',password:'seller-pass-1'},r.token);
 const sr=await call('POST','/auth/login',{store_id:A,name:'بائع',password:'seller-pass-1'});
 s=await screen(seedFor(sr),'/app/settings');assert.ok([...s.d.querySelectorAll('main a')].some(a=>a.getAttribute('href')==='/app/account'&&!a.closest('[hidden]')),'the account card for a seller');s.w.close();
 s=await screen(seedFor(sr));assert.ok(await until(()=>s.$('#pw0')),'the seller can change their password');s.w.close();
 // 7) M4.1.1b: «العرض» لكل الأدوار: الأرقام العربية الهندية والتباين في التخزين المشترك كـ dig وhc في القديمة، والوضع الليلي للجلسة
 s=await screen(seedFor(sr));assert.ok(await until(()=>s.$('#v_dig')&&s.$('#v_hc')),'the display section for a seller too');
 assert.ok(/4–8 أرقام/.test(s.text()),'Western digits by default');assert.equal(s.$('#v_dig').getAttribute('role'),'switch');
 s.set('#pin1','1234');s.click(s.$('#v_dig'));assert.ok(await until(()=>s.stored().dig===1&&/٤–٨ أرقام/.test(s.text())),'dig on: stored and shown');
 assert.equal(s.$('#pin1').value,'1234','a field keeps the digits typed');assert.ok(/الحساب/.test(s.text()));
 s.click(s.$('#v_dig'));assert.ok(await until(()=>s.stored().dig===0&&/4–8 أرقام/.test(s.text())),'dig off: back');
 s.click(s.$('#v_hc'));assert.ok(await until(()=>s.stored().hc===1&&s.d.documentElement.classList.contains('hc')),'hc on');
 s.click(s.$('#v_hc'));assert.ok(await until(()=>s.stored().hc===0&&!s.d.documentElement.classList.contains('hc')),'hc off');
 const radio=v=>s.$('input[name=v_theme][value='+v+']');assert.equal(radio('auto').checked,true,'by the device by default');
 s.click(radio('dark'));assert.ok(await until(()=>s.d.documentElement.dataset.theme==='dark'),'dark');assert.equal(s.w.sessionStorage.getItem('dhahab_theme'),'dark','for the session');
 assert.equal('theme' in s.stored(),false,'not in the shared storage');
 s.click(radio('light'));assert.ok(await until(()=>s.d.documentElement.dataset.theme==='light'));
 s.click(radio('auto'));assert.ok(await until(()=>!s.d.documentElement.hasAttribute('data-theme')));assert.equal(s.w.sessionStorage.getItem('dhahab_theme'),null);
 // L.12.22: «لغة الشاشات» لهذا الجهاز: العربية افتراضياً، واختيار الكوردية يحفظه، والفتح التالي بالكوردية
 const lr=v=>s.$('input[name=v_lang][value='+v+']');assert.equal(lr('ar').checked,true,'Arabic by default');assert.equal(s.w.localStorage.getItem('dhahab_lang'),null);
 assert.ok(s.text().includes('لغة الشاشات')&&s.text().includes('کوردی'));assert.equal(lr('ckb').parentElement.querySelector('span').getAttribute('lang'),'ckb');
 s.click(lr('ar'));await wait(60);assert.equal(s.w.localStorage.getItem('dhahab_lang'),null,'the same language: nothing saved');
 s.click(lr('ckb'));assert.ok(await until(()=>s.w.localStorage.getItem('dhahab_lang')==='ckb'),'saved for this device');s.w.close();
 s=await screen(seedFor(r),'/app/account',undefined,'ckb');assert.ok(await until(()=>s.d.documentElement.lang==='ckb'&&s.text().includes('زمانی شاشەکان')),'opened in Kurdish');
 assert.equal(s.$('input[name=v_lang][value=ckb]').checked,true);s.click(s.$('input[name=v_lang][value=ar]'));assert.ok(await until(()=>s.w.localStorage.getItem('dhahab_lang')==='ar'),'back to Arabic');s.w.close();
 // dig الذي كتبته القديمة يقرؤه أي شاشة من أول رسم، ولوحة المنصة لا تتأثر
 s=await screen(seedFor(r,x=>{x.dig=1;x.hc=1}));assert.ok(await until(()=>/٤–٨ أرقام/.test(s.text())&&!/[0-9]/.test(s.text())),'Arabic-Indic digits from the first render: '+s.text().slice(0,200));
 assert.ok(s.d.documentElement.classList.contains('hc'));
 // ولوحة مالك المنصة بلا تبديل: الانتقال إليها بلا إعادة تحميل يوقفهما، والعودة منها تعيدهما (ملاحظة المنسّق على #303)
 const go=u=>{s.w.history.pushState(null,'',u);s.w.dispatchEvent(new s.w.PopStateEvent('popstate'))};
 go('/app/admin/login');assert.ok(await until(()=>/6 أرقام/.test(s.d.body.textContent)&&!s.d.documentElement.classList.contains('hc')),'the panel: Western digits and no hc: '+s.d.body.textContent.slice(0,160));
 assert.ok(!/[٠-٩]/.test(s.d.body.textContent),'no Arabic-Indic digit in the panel');
 s.w.history.back();assert.ok(await until(()=>s.w.location.pathname==='/app/account'&&/٤–٨ أرقام/.test(s.text())&&s.d.documentElement.classList.contains('hc')),'back: on again');s.w.close();
 // 8) M4.1.1b: رمز عملة المتجر في كل الشاشات بدل «د.ع»
 db.prepare("UPDATE stores SET currency='د.إ' WHERE id=?").run(A);
 s=await screen(seedFor(r),'/app/');assert.ok(await until(()=>s.stored().st&&s.stored().st.currency==='د.إ'&&/د\.إ/.test(s.text())),'the store\'s symbol on the home screen');
 assert.ok(!/د\.ع/.test(s.d.body.textContent),'no د.ع left: '+s.d.body.textContent.slice(0,300));s.w.close();
 db.prepare("UPDATE stores SET currency='د.ع' WHERE id=?").run(A);
 console.log('APP ACCOUNT OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
