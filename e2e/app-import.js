// M3.9.5 (خطة M3.9، القرار 7): «استيراد البيانات» /app/import في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: لا ملف
// قبل قراءة حالة المتجر، والتحقق سطراً بسطر (العدد وأول 8 رسائل)، و«استيراد N سجل» إلى الطابور ثم الخادم، للمخزون والزبائن، وما
// يرفضه الخادم يُرفض قبل الطابور، وغير المالك بلا شاشة، وفي قسم «الإدارة».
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الاستيراد',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'});
 const T=(await call('GET','/state',null,r.token)).origins[0].name;
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,off=false,url='/app/import')=>{
  const html=(await (await fetch(base+url)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+url,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__req=[];w.fetch=(u,o)=>{w.__req.push(String(u));return w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d)=>[...root.querySelectorAll('main button')].find(b=>b.textContent.trim()===t);
  const choose=(input,text)=>{Object.defineProperty(input,'files',{configurable:true,value:[new w.File([text],'x.csv',{type:'text/csv'})]});input.dispatchEvent(new w.Event('change',{bubbles:true}))};
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY)),sec=id=>$('#'+id).closest('section');
  return {w,d,$,press,btn,choose,stored,sec,text:()=>$('main').textContent}};

 // 1) قبل قراءة حالة المتجر: لا ملف
 let s=await screen(seedFor(r),true);
 assert.equal(s.d.querySelector('nav[aria-label=الأقسام] [aria-current=page]').textContent,'الإدارة','in the admin section');
 assert.ok(/تُقرأ حالة المتجر أولاً/.test(s.text()));assert.ok(s.$('#imf_inv').disabled&&s.$('#imf_cu').disabled,'no file before the read');s.w.close();
 // 2) المالك: المخزون
 s=await screen(seedFor(r));assert.ok(await until(()=>!s.$('#imf_inv').disabled),'read');assert.ok(!/تُقرأ حالة المتجر أولاً/.test(s.text()));
 const bad=Array.from({length:10},(_,i)=>`سيئ${i},0,21,${T},,`).join('\n');
 s.choose(s.$('#imf_inv'),`الاسم,الوزن,العيار,المنشأ,موسوم,باركود\nخاتم,5.3,21,${T},نعم,\n"سوار ""ذهبي"", كبير",12.25,18,${T},لا,BC-1\nقلادة,2,19,${T},,\nحلق,2,21,مريخي,,\n${'ن'.repeat(81)},1,21,${T},,\nثقيل,100001,21,${T},,\nطقم;46.3;22;${T};yes;X9\n${bad}\n`);
 const inv=()=>s.sec('im_inv');
 assert.ok(await until(()=>/3 سجل صالح · 14 خطأ/.test(inv().textContent)),'the count: '+inv().textContent);
 const lines=[...inv().querySelectorAll('li')].map(x=>x.textContent);assert.equal(lines.length,8,'the first 8 messages');
 assert.deepEqual(lines.slice(0,4),['• سطر 4: عيار غير معتمد (19)','• سطر 5: منشأ غير معرَّف (مريخي)','• سطر 6: الاسم/الوزن غير صالح','• سطر 7: الاسم/الوزن غير صالح']);
 const n0=s.stored().outbox.length;await s.press(s.btn('استيراد 3 سجل',inv()));
 assert.ok(await until(()=>/أُضيفت 3 سجل إلى الطابور وتُزامَن تلقائياً/.test(s.text())),'done');assert.equal(inv().querySelector('[role=status],[role=alert]'),null,'the preview is cleared');assert.equal(s.$('#imf_inv').value,'');
 assert.ok(await until(()=>s.stored().outbox.length===0),'sent');assert.ok(n0===0);
 const items=(await call('GET','/state',null,r.token)).items;
 const got=n=>items.find(i=>i.name===n);assert.ok(got('خاتم')&&got('سوار "ذهبي", كبير')&&got('طقم'),'on the server');
 assert.deepEqual([got('خاتم').w,got('خاتم').k,!!got('خاتم').stamped,got('سوار "ذهبي", كبير').barcode,!!got('سوار "ذهبي", كبير').stamped,got('طقم').barcode,got('طقم').w],[5.3,21,true,'BC-1',false,'X9',46.3]);
 // الزبائن
 const cu=()=>s.sec('im_cu');
 s.choose(s.$('#imf_cu'),'الاسم,واتساب,الهوية,ملاحظات\nأحمد علي,07701234567,,يفضل الإماراتي\nسارة,123,,\nليلى,,A123,"ملاحظة, طويلة"\n');
 assert.ok(await until(()=>/2 سجل صالح · 1 خطأ/.test(cu().textContent)));assert.ok(/سطر 3: رقم غير صالح/.test(cu().textContent));
 await s.press(s.btn('استيراد 2 سجل',cu()));assert.ok(await until(()=>/أُضيفت 2 سجل/.test(s.text())&&s.stored().outbox.length===0));
 const cus=(await call('GET','/state',null,r.token)).customers;
 assert.ok(cus.some(c=>c.name==='أحمد علي'&&c.phone==='9647701234567'&&c.notes==='يفضل الإماراتي'),'the phone with the country code');assert.ok(cus.some(c=>c.name==='ليلى'&&c.phone===''&&c.notes==='ملاحظة, طويلة'));
 // ملف بلا سطر صالح: لا زر
 s.choose(s.$('#imf_cu'),'h\n,1\n');assert.ok(await until(()=>/0 سجل صالح · 1 خطأ/.test(cu().textContent)));assert.equal(s.btn('استيراد 0 سجل',cu()),undefined);s.w.close();
 // 3) البائع
 s=await screen(seedFor(sl));assert.ok(await until(()=>/المالك وحده يستورد البيانات\./.test(s.text())));assert.equal(s.$('#imf_inv'),null);s.w.close();
 srv.close();console.log('app-import OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
