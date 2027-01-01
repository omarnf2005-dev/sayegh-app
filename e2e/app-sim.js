// M3.9.6 (خطة M3.9، القرار 8): «أدوات الاختبار» في «الإدارة» /app/settings في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/.
// يثبت: البطاقة للمالك وحده، و«تشغيل محاكاة الانقطاع» يقطع كل طلب قبل أن يُرسَل (لا طلب يخرج من الصفحة) والعمل يستمر في الطابور،
// والمؤشر يقول «محاكاة الانقطاع» بعدد ما ينتظر، والمحاكاة تبقى عند التنقّل داخل التطبيق، ولا تُكتب في أي تخزين ولا تصل إلى تبويب
// آخر، و«إيقاف المحاكاة» أو الضغط على المؤشر يعيد الاتصال ويرسل الطابور، وإعادة التحميل توقفها.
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات التجربة',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'});
 const pr=await call('POST','/sync/push',{ops:[{op_id:C.uid(),type:'price.set',payload:{prices:{18:98000,21:121000,24:141000}},t:Date.now()}]},r.token);assert.equal(pr.results[0].status,'applied',JSON.stringify(pr));
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,url='/app/settings',storage)=>{
  const html=(await (await fetch(base+url)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+url,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__req=[];w.fetch=(u,o)=>{w.__req.push(String(u));return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};if(seed)w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=t=>[...d.querySelectorAll('main button')].find(b=>b.textContent.trim()===t);
  const pill=()=>[...d.querySelectorAll('[role=status]')].map(x=>x.textContent).find(t=>/متصل|بانتظار|اتصال|محاكاة/.test(t))||'';
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const link=t=>[...d.querySelectorAll('a')].find(a=>a.textContent.includes(t));
  return {w,d,$,click,press,btn,pill,stored,link,text:()=>$('main').textContent}};

 // 1) المالك
 let s=await screen(seedFor(r));
 assert.ok(await until(()=>/متصل/.test(s.pill())&&s.stored().readSid===A),'online and read: '+s.pill());
 assert.ok(/أدوات الاختبار/.test(s.text())&&/الحالة: متوقفة/.test(s.text()));
 await s.press(s.btn('تشغيل محاكاة الانقطاع'));
 assert.ok(await until(()=>/^محاكاة الانقطاع · اضغط للإيقاف$/.test(s.pill())),'the indicator: '+s.pill());assert.ok(/الحالة: مفعّلة \(الإنترنت مقطوع\)/.test(s.text()));assert.ok(s.btn('إيقاف المحاكاة'));
 const kept=JSON.stringify(s.stored());assert.ok(!/sim/i.test(Object.keys(s.stored()).join(','))&&!kept.includes('محاكاة'),'nothing of it in the storage: '+Object.keys(s.stored()).filter(k=>/sim/i.test(k))+' '+kept.includes('محاكاة'));
 for(let i=0;i<s.w.localStorage.length;i++)assert.ok(!/sim/i.test(s.w.localStorage.key(i)),s.w.localStorage.key(i));
 // التنقّل داخل التطبيق: تبقى، والعمل يستمر في الطابور ولا طلب يخرج
 const n0=s.w.__req.length;await s.press(s.link('سعر اليوم'));assert.ok(await until(()=>s.$('#p21')),'the prices screen (a new shell checks the connection: no request either)');
 const set=(id,v)=>{const el=s.$(id),f=Object.getOwnPropertyDescriptor(s.w.HTMLInputElement.prototype,'value').set;f.call(el,v);el.dispatchEvent(new s.w.Event('input',{bubbles:true}))};
 set('#p18','99000');set('#p21','122000');set('#p24','142000');s.click(s.$('main button[type=submit]'));
 assert.ok(await until(()=>s.stored().outbox.length===1),'queued');assert.ok(await until(()=>/^محاكاة الانقطاع · 1 بانتظار الإرسال · اضغط للإيقاف$/.test(s.pill())),'with what waits: '+s.pill());
 await wait(1200);assert.equal(s.w.__req.length,n0,'no request leaves the page: '+s.w.__req.slice(n0));
 // تبويب آخر بالتخزين نفسه لا يعرف المحاكاة: يتصل ويرسل
 const store2=s.w.localStorage.getItem(C.KEY);let t=await screen(store2,'/app/settings');
 assert.ok(await until(()=>/الحالة: متوقفة/.test(t.text())&&/متصل/.test(t.pill())),'the other tab is online: '+t.pill());t.w.close();
 // إيقاف بالضغط على المؤشر: اتصال ومزامنة
 assert.equal((await call('GET','/state',null,r.token)).prices[21],122000,'the other tab sent it');
 s.click([...s.d.querySelectorAll('button')].find(b=>b.title==='اضغط لإيقاف محاكاة الانقطاع'));
 assert.ok(await until(()=>/متصل/.test(s.pill())&&s.w.__req.length>n0,3000),'online again at once, not at the next 8-second check: '+s.pill());
 // تشغيل ثم «إيقاف المحاكاة» من البطاقة
 await s.press(s.link('الإدارة'));assert.ok(await until(()=>s.btn('تشغيل محاكاة الانقطاع')));await s.press(s.btn('تشغيل محاكاة الانقطاع'));assert.ok(await until(()=>/محاكاة الانقطاع/.test(s.pill())));
 await s.press(s.btn('إيقاف المحاكاة'));assert.ok(await until(()=>/متصل/.test(s.pill())&&/الحالة: متوقفة/.test(s.text()),3000));
 // إعادة التحميل توقفها
 await s.press(s.btn('تشغيل محاكاة الانقطاع'));assert.ok(await until(()=>/محاكاة الانقطاع/.test(s.pill())));const keep=s.w.localStorage.getItem(C.KEY);s.w.close();
 s=await screen(keep);assert.ok(await until(()=>/متصل/.test(s.pill())&&/الحالة: متوقفة/.test(s.text())),'stopped after a reload');s.w.close();
 // 2) البائع: بلا البطاقة
 s=await screen(seedFor(sl));assert.ok(await until(()=>/الإدارة/.test(s.text())));assert.ok(!/أدوات الاختبار/.test(s.text()),'no card for the seller');s.w.close();
 srv.close();console.log('app-sim OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
