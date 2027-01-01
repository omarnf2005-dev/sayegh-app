// M3.2.3 (خطة M3.2): شاشة مصدر الأسعار (/app/price-source) في jsdom على الخادم الحقيقي وخادم IQWealth وهمي (IQW_BASE، كما test3.js)،
// من نسخة الاختبار web/dist-e2e/ (تفشل إن غابت). يثبت: رسائل الخادم عند الحفظ (المفتاح والإقرار والفترة بلا تقريب)، واختبار الاتصال
// بنتيجته، والحفظ ثم الجلب الآن تلقائياً وقراءة الحالة، وأن المفتاح لا يصل إلى المتصفح، والجلب الآن، والفشل، والقفزة المعلّقة
// واعتمادها، والإيقاف بعد تعديل يدوي، والعودة إلى اليدوي، وأن غير المالك لا يرى الإعداد، والروابط إليها (الإدارة وسعر اليوم والقديمة).
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const KEY=['iqw','e2e','test','only'].join('_');// مفتاح وهمي للخادم الوهمي، يُبنى في التشغيل
const GOOD={gold:{karat_24:{gram:120000,mithqal:600000},karat_22:{gram:110000,mithqal:550000},karat_21:{gram:105000,mithqal:525000},karat_18:{gram:90000,mithqal:450000}},timestamp:'2026-12-24T08:00:00Z'};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 let mode='ok',body=null;
 const mock=http.createServer((req,res)=>{if(req.headers.authorization!=='Bearer '+KEY){res.writeHead(401);return res.end('{}')}
  if(mode==='down'){res.writeHead(500);return res.end('{}')}res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(body||GOOD))});
 process.env.JWT_SECRET=process.env.JWT_SECRET||require('crypto').randomBytes(32).toString('hex');// يشفّر الخادم المفتاح به (جذر عشوائي لهذا التشغيل)
 await new Promise(r=>mock.listen(0,r));process.env.IQW_BASE=`http://localhost:${mock.address().port}/api/v1`;
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات المصدر',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/sync/push',{device:'d',ops:[{op_id:C.uid(),type:'price.set',payload:{prices:{18:89000,21:104000,22:109000,24:119000}},t:Date.now()}]},r.token);
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,at='/app/price-source',off=false)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__sent=[];w.fetch=(u,o)=>{if(w.__off)return Promise.reject(new TypeError('offline'));if(String(u).endsWith('/prices/source'))w.__sent.push(JSON.parse(o.body));return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const btn=t=>[...d.querySelectorAll('main button')].find(b=>b.textContent===t);
  const press=async t=>{await wait(60);click(btn(t))};// يُرسم ما كُتب قبل الضغط، كما يحدث لمستخدم
  const notes=()=>[...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,set,click,btn,press,notes,stored,text:()=>$('main').textContent}};
 const say=async(s,t,why)=>assert.ok(await until(()=>s.notes().some(n=>n.includes(t))),why+': '+t);

 // 0) قبل أن يقرأ الجهاز حالة المتجر: لا نموذج، فلا تُحفظ القيم الافتراضية فوق الإعدادات، ثم يظهر حين تصل
 let s=await screen(seedFor(r),'/app/price-source',true);await wait(300);
 assert.equal(s.$('form'),null,'no form before the first read');assert.ok(/لم تُقرأ إعدادات المتجر على هذا الجهاز بعد/.test(s.text()));
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.$('#iq_src')),'shown once read');s.w.close();
 // 1) يدوي في البداية
 s=await screen(seedFor(r));await until(()=>s.stored().st&&s.stored().st.price_source);
 assert.equal(s.$('#iq_src').value,'manual');assert.ok(/اختر «IQWealth تلقائي» وأدخل مفتاحك/.test(s.text()));assert.equal(s.btn('جلب الآن'),undefined,'no sync-now while manual');
 assert.equal(s.$('#iq_key').type,'password');assert.ok(!/محفوظ/.test(s.$('label[for=iq_key]').textContent));
 // 2) رسائل الخادم
 s.set('#iq_src','iqwealth');await s.press('حفظ');await say(s,'أدخل مفتاح API أولاً','no key');
 s.set('#iq_key',KEY);await s.press('حفظ');await say(s,'يجب الإقرار بشروط الاستخدام أولاً','no ack');
 s.click(s.$('#iq_ack'));assert.ok(await until(()=>s.$('#iq_ack').checked));
 s.set('#iq_iv','10');await s.press('حفظ');await say(s,'الفترة بين 20 و720 دقيقة','interval range');
 s.set('#iq_iv','30.5');await s.press('حفظ');await say(s,'الفترة بين 20 و720 دقيقة','a fraction is refused, not rounded');
 s.set('#iq_iv','45');s.set('#iq_oh','0');await s.press('حفظ');await say(s,'مدة إيقاف الجلب بين 1 و48 ساعة','override range');
 s.set('#iq_oh','6');
 assert.equal((await call('GET','/state',null,r.token)).store.price_source,'manual','nothing saved yet');
 // 3) اختبار الاتصال بالمفتاح المكتوب
 await s.press('اختبار الاتصال');assert.ok(await until(()=>s.$('section[aria-labelledby=tr]')),'the result');
 const res=s.$('section[aria-labelledby=tr]');
 assert.deepEqual([...res.querySelectorAll('tbody tr')].map(t=>[...t.children].map(c=>c.textContent)),[['عيار 24','120,000','600,000'],['عيار 22','110,000','550,000'],['عيار 21','105,000','525,000'],['عيار 18','90,000','450,000']],'the parsed prices');
 assert.ok(/وقت المصدر: 2026-12-24T08:00:00Z/.test(res.textContent));assert.ok(/نص الاستجابة كما وصل/.test(res.textContent));assert.ok(/طلبات اليوم: \d+\/100/.test(res.textContent));
 s.click([...res.querySelectorAll('button')].find(b=>b.textContent==='إغلاق'));assert.ok(await until(()=>!s.$('section[aria-labelledby=tr]')),'closed');
 // 4) الحفظ ثم الجلب تلقائياً (بطريقة «تلقائي مع الحماية»؛ والمراجعة قبل الاعتماد، الافتراضية، في 8ب)
 assert.equal(s.$('#iq_rv').value,'review','review before apply by default');s.set('#iq_rv','auto');
 await s.press('حفظ');await say(s,'تم جلب الأسعار وتطبيقها','saved, then fetched');
 let sv=await call('GET','/state',null,r.token);
 assert.deepEqual([sv.store.price_source,sv.store.iqw_interval,sv.store.iqw_override_h,!!sv.store.iqw_license,sv.prices['21']],['iqwealth',45,6,true,105000],'on the server');
 assert.ok(await until(()=>s.stored().st.price_source==='iqwealth'&&s.stored().prices['21']===105000),'read back');
 assert.equal(s.$('#iq_key').value,'','the key field is cleared');assert.ok(/محفوظ ✓/.test(s.$('label[for=iq_key]').textContent),'saved mark');
 assert.ok(!s.w.localStorage.getItem(C.KEY).includes(KEY)&&!s.w.localStorage.getItem(C.KEY).includes('v2:'),'the key never reaches the browser');
 assert.ok(await until(()=>/آخر جلب ناجح: /.test(s.text())&&/طلبات اليوم \d+\/100/.test(s.text())),'the status line');assert.ok(/iraqsm\.com/.test(s.text()));
 await s.press('جلب الآن');await say(s,'الأسعار محدّثة — لا تغيير','fetch now, nothing new');
 // 5) فشل الجلب
 mode='down';await s.press('جلب الآن');assert.ok(await until(()=>s.$('main [role=alert]')&&/HTTP 500/.test(s.$('main [role=alert]').textContent)),'the failure, from the server');
 assert.ok(await until(()=>[...s.d.querySelectorAll('section[aria-label="حالة الجلب"] [role=status]')].some(x=>/HTTP 500/.test(x.textContent))),'kept in the status, as a warning');mode='ok';
 // 6) قفزة معلّقة واعتمادها
 body={gold:{karat_24:{gram:160000},karat_22:{gram:146000},karat_21:{gram:140000},karat_18:{gram:120000}}};
 await s.press('جلب الآن');assert.ok(await until(()=>s.btn('اعتماد الأسعار الجديدة')),'pending: the approve button');
 assert.ok(/الجديد: ع24: 160,000 · ع22: 146,000 · ع21: 140,000 · ع18: 120,000/.test(s.text()),'the pending prices');assert.equal(s.stored().prices['21'],105000,'not applied yet');
 await s.press('اعتماد الأسعار الجديدة');await say(s,'اعتُمدت الأسعار','approved');
 assert.ok(await until(()=>s.stored().prices['21']===140000&&!s.btn('اعتماد الأسعار الجديدة')),'applied and read back');body=null;s.w.close();
 // 7) الإيقاف بعد تعديل يدوي
 await call('POST','/sync/push',{device:'d',ops:[{op_id:C.uid(),type:'price.set',payload:{prices:{18:120000,21:140000,24:160000}},t:Date.now()}]},r.token);
 s=await screen(seedFor(r));assert.ok(await until(()=>/الجلب موقوف مؤقتاً حتى .* بعد تعديلك اليدوي/.test(s.text())),'paused after a manual price');
 assert.deepEqual([s.$('#iq_src').value,s.$('#iq_iv').value,s.$('#iq_oh').value,s.$('#iq_ack').checked],['iqwealth','45','6',true],'the fields follow the saved settings once read, not the defaults');
 const put=fn=>{const x=JSON.parse(s.w.localStorage.getItem(C.KEY));fn(x);s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))};
 s.set('#iq_oh','12');put(x=>{x.st.iqw_interval=90});await wait(150);
 assert.deepEqual([s.$('#iq_iv').value,s.$('#iq_oh').value],['45','12'],'a later read does not overwrite what the owner is editing');
 put(x=>{x.st.iqw_interval=45});s.set('#iq_oh','6');
 // 8) العودة إلى اليدوي
 s.set('#iq_src','manual');await s.press('حفظ');await say(s,'حُفظ مصدر الأسعار','back to manual');
 assert.ok(await until(()=>!s.btn('جلب الآن')),'no sync-now');sv=await call('GET','/state',null,r.token);assert.equal(sv.store.price_source,'manual');
 // الحقل فارغ: لا يُرسل المفتاح أصلاً، فيبقى المحفوظ، ويعود التلقائي بلا كتابته مرة أخرى
 assert.equal(s.$('#iq_key').value,'');assert.ok(!('api_key' in s.w.__sent.at(-1))&&!('clear_key' in s.w.__sent.at(-1)),'an empty field sends no key');
 assert.deepEqual([sv.store.iqw_interval,!!sv.store.iqw_license],[45,true],'the other settings kept');
 assert.equal(sv.store.iqw_has_key,true,'the saved key is kept');
 s.set('#iq_src','iqwealth');await s.press('حفظ');
 assert.ok(await until(async()=>(await call('GET','/state',null,r.token)).store.price_source==='iqwealth'),'automatic again with the kept key');assert.ok(!('api_key' in s.w.__sent.at(-1)));
 // 8ب) مراجعة قبل الاعتماد: الجلب ينتظر بجانب الحالي، والبيع بالحالي، ثم الاعتماد بعد تعديل
 assert.equal(s.$('#iq_rv').value,'auto','the saved mode read back');
 await call('POST','/sync/push',{device:'d',ops:[{op_id:C.uid(),type:'price.set',payload:{prices:{18:90000,21:105000,22:110000,24:120000}},t:Date.now()}]},r.token);
 s.set('#iq_rv','review');await s.press('حفظ');
 assert.ok(await until(async()=>(await call('GET','/state',null,r.token)).store.iqw_status.review===true),'review saved');
 body={gold:{karat_24:{gram:124000},karat_22:{gram:113000},karat_21:{gram:108000},karat_18:{gram:93000}}};
 await s.press('جلب الآن');await say(s,'أسعار جديدة بانتظار اعتمادك','fetched, waiting');
 assert.ok(await until(()=>s.$('section[aria-labelledby=iq_pend]')),'the review section');
 const pend=s.$('section[aria-labelledby=iq_pend]');
 assert.deepEqual([...pend.querySelectorAll('li')].map(x=>x.textContent),['عيار 24: 120,000 ← 124,000','عيار 22: 110,000 ← 113,000','عيار 21: 105,000 ← 108,000','عيار 18: 90,000 ← 93,000'],'current beside fetched');
 assert.ok(/يبقى البيع بالأسعار الحالية حتى تعتمد/.test(pend.textContent));assert.equal(s.stored().prices['21'],105000,'sales keep the current price');
 s.click(s.$('#iq_edit'));assert.ok(await until(()=>s.$('#iq_ed_21')),'edit fields');assert.equal(s.$('#iq_ed_21').value,'108000');
 s.set('#iq_ed_21','107500');await s.press('اعتماد الأسعار الجديدة');await say(s,'اعتُمدت الأسعار','approved after editing');
 assert.ok(await until(()=>s.stored().prices['21']===107500&&s.stored().prices['24']===124000&&!s.$('section[aria-labelledby=iq_pend]')),'applied as edited');body=null;s.w.close();
 // 9) غير المالك
 await call('POST','/users',{name:'بائع',role:'seller',password:'seller-pass-1'},r.token);
 const sr=await call('POST','/auth/login',{store_id:A,name:'بائع',password:'seller-pass-1'});
 s=await screen(seedFor(sr));assert.equal(s.$('form'),null,'no form');assert.ok(/المالك وحده يضبط مصدر الأسعار/.test(s.text()));s.w.close();
 // 10) الروابط: «الإدارة» وسعر اليوم للمالك وحده، والقديمة
 const links=async(x,at)=>{const h=await screen(seedFor(x),at);const l=[...h.d.querySelectorAll('main a')].map(a=>a.getAttribute('href'));h.w.close();return l};
 assert.ok((await links(r,'/app/settings')).includes('/app/price-source'));assert.ok(!(await links(sr,'/app/settings')).includes('/app/price-source'));
 assert.ok((await links(r,'/app/prices')).includes('/app/price-source'));assert.ok(!(await links(sr,'/app/prices')).includes('/app/price-source'));
 console.log('APP PRICE SOURCE OK');srv.close();mock.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
