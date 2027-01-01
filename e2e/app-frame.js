// M3.2.0 (خطة M3.2): هيكل التطبيق الجديد في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/ (تفشل إن غابت). يثبت: بلا دخول
// يُفتح /app/login، والأقسام السبعة (الجديد منها داخل التطبيق والباقي إلى القديمة على /)، والترويسة (اسم المتجر وسعر عيار 21 من الخادم)،
// والمزامنة عند الفتح (عملية في الطابور تُرسل، والتخزين يُقرأ من الخادم، ومؤشر الاتصال «متصل»)، والانقطاع («دون اتصال» بالعدد ثم الإرسال
// عند العودة)، والجلسة المرفوضة (401) تُنهى كما expire() ويُفتح الدخول والطابور باقٍ، و«المزيد» على الهاتف، والخروج.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الهيكل',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/sync/push',{device:'d',ops:[{op_id:C.uid(),type:'price.set',payload:{prices:{18:110000,21:129500,24:148000}},t:Date.now(),sid:A}]},r.token);
 const seedFor=(x,f)=>{const s=mem();C.applyLogin(s,x);if(f)C.update(s,f);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=false;w.__offApi=false;w.__pass=false;w.__hold=null;w.fetch=(u,o)=>w.__pass&&!String(u).includes('/health')?(w.__held=(w.__held||0)+1,Promise.resolve(w.__hold).then(()=>fetch(new URL(u,base+'/'),o&&{...o,signal:undefined}))):w.__off||(w.__offApi&&!String(u).includes('/health'))?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});
   w.confirm=()=>true;if(seed)w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY)||'null');
  const net=()=>([...d.querySelectorAll('[role=status]')].find(x=>x.querySelector('i'))||{}).textContent;
  return {w,d,$,click,stored,net}};

 // 1) بلا دخول
 let s=await screen('/app/settings');assert.ok(await until(()=>s.w.location.pathname==='/app/login'&&s.$('#lp')),'no session: the login screen');s.w.close();

 // 2) داخلاً، وعملية في الطابور: تُرسل عند الفتح، ويُقرأ التخزين من الخادم
 const op={op_id:C.uid(),type:'price.set',payload:{prices:{18:111000,21:130000,24:149000}},t:Date.now(),sid:A};
 s=await screen('/app/settings',seedFor(r,x=>{x.outbox.push(op);x.auL.push({t:1,type:'تحديث سعر'})}));
 assert.ok(await until(()=>s.$('h1')&&s.$('h1').textContent==='الإدارة'),'the admin section');
 const navs=[...s.d.querySelectorAll('nav[aria-label=الأقسام]')];assert.equal(navs.length,2,'sidebar and bottom bar');
 const side=[...navs[0].querySelectorAll('a')].map(a=>[a.textContent,a.getAttribute('href')]);
 assert.deepEqual(side,[['الرئيسية','/app/'],['البيع والاستبدال','/app/sale'],['المخزون','/app/inventory'],['الأمانات','/app/amanat'],['الزبائن','/app/customers'],['التقارير','/app/reports'],['التحليلات','/app/analytics'],['الإدارة','/app/settings']],'the sections, old ones to their tab in the old app (the amanat in the new one since M3.5.1, the reports since M3.7.4, the customers since M3.9.0)');
 assert.equal(navs[0].querySelector('[aria-current=page]').textContent,'الإدارة');
 assert.ok(await until(()=>s.stored().outbox.length===0),'the queue was sent');
 assert.ok(await until(()=>s.stored().prices['21']===130000&&s.stored().st.name==='مجوهرات الهيكل'),'read back from the server');
 assert.deepEqual(s.stored().auL,[],'the device log is cleared, as core.js does');
 assert.ok(await until(()=>/مجوهرات الهيكل/.test(s.$('header').textContent)&&/عيار 21\s*130,000/.test(s.$('header').textContent.replace(/\s+/g,' '))),'the header: store and today\'s 21');
 assert.ok(await until(()=>s.net()==='متصل · كل شيء محفوظ'),'online');
 assert.ok(/أحمد/.test(navs[0].textContent)&&/مالك/.test(navs[0].textContent),'the user and role');
 // التنقّل إلى التحقق الثنائي داخل الهيكل بلا إعادة تحميل
 s.w.__same=1;s.click([...s.d.querySelectorAll('main a')].find(a=>/التحقق الثنائي/.test(a.textContent)));
 assert.ok(await until(()=>s.w.location.pathname==='/app/security'&&s.$('h1').textContent==='التحقق الثنائي'),'2FA inside the frame');
 assert.equal(s.w.__same,1,'no reload');
 // الانقطاع: عملية جديدة تنتظر، ثم تُرسل عند العودة
 s.w.__off=true;s.w.dispatchEvent(new s.w.Event('offline'));
 assert.ok(await until(()=>/دون اتصال/.test(s.net()||'')),'offline');
 C.enqueue({getItem:k=>s.w.localStorage.getItem(k),setItem:(k,v)=>s.w.localStorage.setItem(k,v)},'price.set',{prices:{18:112000,21:131000,24:150000}});
 s.w.dispatchEvent(new s.w.Event('dhahab:store'));
 assert.ok(await until(()=>/دون اتصال · العمل مستمر · 1 بانتظار الإرسال/.test(s.net()||'')),'offline with 1 waiting');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));
 assert.ok(await until(()=>s.stored().outbox.length===0&&s.stored().prices['21']===131000),'sent when back online');
 assert.ok(await until(()=>s.net()==='متصل · كل شيء محفوظ'));
 // الخادم يجيب /health لكن المزامنة تنقطع: دون اتصال
 s.w.__offApi=true;s.click(s.$('header button'));assert.ok(await until(()=>/دون اتصال/.test(s.net()||'')),'a failed sync shows offline');
 s.w.__offApi=false;s.click(s.$('header button'));assert.ok(await until(()=>s.net()==='متصل · كل شيء محفوظ'),'and back');
 // M4.1.1b: مزامنة بدأت قبل الانقطاع ونجحت بعده لا تُظهر «متصل» فوق فحص أحدث منها (سبب الفشل المتقطّع في «offline» أعلاه)
 let release;s.w.__hold=new Promise(r=>{release=r});s.w.__held=0;s.w.__pass=true;s.w.dispatchEvent(new s.w.Event('dhahab:sync'));
 assert.ok(await until(()=>s.w.__held>0),'a sync is under way');
 s.w.__off=true;s.w.dispatchEvent(new s.w.Event('offline'));assert.ok(await until(()=>/دون اتصال/.test(s.net()||'')),'offline while it runs');
 release();await wait(400);assert.ok(/دون اتصال/.test(s.net()||''),'the late success does not show online: '+s.net());
 s.w.__pass=false;s.w.__hold=null;s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.net()==='متصل · كل شيء محفوظ'),'and back once the server answers');
 // «المزيد» على الهاتف (الهيكل نفسه في الشاشة الثانية، فتُقرأ القوائم من جديد)
 const nav2=[...s.d.querySelectorAll('nav[aria-label=الأقسام]')];
 const more=[...nav2[1].querySelectorAll('button')].find(b=>b.textContent==='المزيد');assert.equal(more.getAttribute('aria-expanded'),'false');
 s.click(more);assert.ok(await until(()=>s.$('#more')&&more.getAttribute('aria-expanded')==='true'),'more opens');
 assert.equal([...s.$('#more').querySelectorAll('a')].length,8,'all sections (with the analytics, M3.7b.4)');
 // الخروج: الجلسة تُمسح ويُفتح الدخول
 s.click([...nav2[0].querySelectorAll('button')].find(b=>b.textContent==='خروج'));
 assert.ok(await until(()=>s.w.location.pathname==='/app/login'),'logged out');assert.equal(s.stored().auth,null);s.w.close();

 // 3) جلسة يرفضها الخادم (401): تُنهى، والطابور باقٍ، ويُفتح الدخول بتنبيه انتهاء الجلسة
 const bad={...r,token:r.token.slice(0,-4)+'xxxx'};
 s=await screen('/app/settings',seedFor(bad,x=>{x.outbox.push({...op,op_id:C.uid()})}));
 assert.ok(await until(()=>s.w.location.pathname==='/app/login'),'expired: login');
 assert.deepEqual([s.stored().auth,s.stored().expired,s.stored().outbox.length],[null,1,1],'as expire(): the queue is kept');
 assert.ok(await until(()=>/انتهت جلستك/.test(s.d.body.textContent)),'the login says the session ended');s.w.close();
 console.log('APP FRAME OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
