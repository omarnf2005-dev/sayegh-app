// M3.9.1 (خطة M3.9، القرار 3): رسائل واتساب /app/messages في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: «كيف
// يعمل» ورقم المدير أو تنبيه غيابه، والمجموعات الأربع بعددها كما V.wa (جاهزة باسم الزبون أو الرقم ونوعها ونصها ومن جهّزها، وفُتحت،
// والتذكيرات المقترحة كما amSuggest، وآخر 15 مرسلة)، و«فتح واتساب» (wa.mark «فُتح» ورابط wa.me) و«إعادة الفتح» بلا عملية، و«إهمال»
// و«تم الإرسال ✓»، و«تجهيز وفتح واتساب» كتذكير الأمانات (wa.queue وwa.mark والمرجع)، وبلا رقم رسالة، ثم الخادم، و«رسائل واتساب» في
// ترويسة الزبائن للمالك بعدد ما ينتظر، والبائع بلا شاشة، ولا أزرار قبل القراءة الأولى.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const ymd=t=>{const d=new Date(t);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الرسائل',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(fn)C.update(s,fn);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const ss=mem();C.applyLogin(ss,sl);const sapi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ss).auth.token,base);
 const cu1=C.uid(),amB=C.uid(),amD=C.uid(),amL=C.uid(),w1=C.uid(),w2=C.uid(),w3=C.uid(),w4=C.uid(),now=Date.now();
 C.enqueue(ns,'customer.set',{id:cu1,name:'زينب عبد الله',phone:'07902223141'});
 C.enqueue(ns,'amanah.add',{item_id:amB,cust_id:cu1,customer:'زينب عبد الله',phone:'07902223141',name:'سوار',w:24,k:21,reason:'إصلاح',due:ymd(now+2*864e5)});
 C.enqueue(ns,'amanah.add',{item_id:amD,customer:'أم علي',phone:'07701112233',name:'خاتم',w:4,k:21,reason:'فحص',due:ymd(now)});
 C.enqueue(ns,'amanah.add',{item_id:amL,customer:'بلا رقم',phone:'',name:'حلق',w:3,k:18,reason:'ضمان',due:ymd(now-9*864e5)});
 C.enqueue(ns,'wa.queue',{id:w3,cust_id:cu1,phone:'9647902223141',text:'رسالة فُتحت',kind:'offer',ref:''});C.enqueue(ns,'wa.mark',{id:w3,status:'opened'});
 C.enqueue(ns,'wa.queue',{id:w4,phone:'9647700000000',text:'رسالة أُرسلت',kind:'custom',ref:''});C.enqueue(ns,'wa.mark',{id:w4,status:'sent'});
 assert.equal((await C.pushAll(ns,napi)).applied,8);
 C.enqueue(ss,'wa.queue',{id:w1,cust_id:cu1,phone:'9647902223141',text:'شكراً لتعاملكم يا زينب',kind:'thanks',ref:'inv:S-1'});
 C.enqueue(ss,'wa.queue',{id:w2,phone:'9647705554433',text:'وصلنا ما يناسبكم',kind:'offer',ref:''});
 assert.equal((await C.pushAll(ss,sapi)).applied,2);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,url='/app/messages',off=false)=>{
  const html=(await (await fetch(base+url)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+url,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__opened=[];w.open=(u)=>{w.__opened.push(u)};w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const sec=id=>$('#'+id).closest('section');
  return {w,d,$,click,press,btn,stored,sec,text:()=>$('main').textContent,row:id=>$(`[data-wa="${id}"]`)}};

 // 1) المالك: المجموعات الأربع بعددها، وبلا رقم مدير
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.stored().wa.length===4),'the queue read from /state');
 assert.ok(/لا يُرسل النظام شيئاً تلقائياً/.test(s.text()));assert.ok(/لم يُضبط رقم واتساب المدير بعد — أضفه من إعدادات المتجر/.test(s.text()));
 assert.equal(s.d.querySelector('nav[aria-label=الأقسام] [aria-current=page]').textContent,'الزبائن','in the customers section');
 assert.ok(await until(()=>/جاهزة للإرسال \(2\)/.test(s.sec('wa_q').textContent)),s.sec('wa_q').textContent);
 assert.ok(/فُتحت وتنتظر تأكيد الإرسال \(1\)/.test(s.sec('wa_o').textContent)&&/تذكيرات أمانات مقترحة \(3\)/.test(s.sec('wa_s').textContent)&&/سجل الإرسال \(آخر 15\)/.test(s.sec('wa_l').textContent));
 const r1=s.row(w1).textContent;assert.ok(r1.includes('زينب عبد الله')&&r1.includes('شكر بعد البيع')&&r1.includes('شكراً لتعاملكم يا زينب')&&r1.includes('جهّزها علي'),'the customer\'s name, kind, text and who: '+r1);
 assert.ok(s.row(w2).textContent.includes('9647705554433'),'the number with no customer');
 assert.ok(s.sec('wa_l').textContent.includes('9647700000000 · رسالة حرّة'),'the log');
 const sgText=s.sec('wa_s').textContent;assert.ok(/زينب عبد الله\s*تذكير أمانة \(قبل 3 أيام\)/.test(sgText)&&/أم علي\s*تذكير أمانة \(يوم الاستحقاق\)/.test(sgText)&&/بلا رقم\s*تذكير أمانة \(متأخرة أسبوعاً\)/.test(sgText),sgText);
 assert.ok(sgText.includes('خاتم · استحقاق '+ymd(now)));
 // 2) «فتح واتساب» و«إهمال»، و«إعادة الفتح» بلا عملية، و«تم الإرسال ✓»
 s.w.__off=true;const q0=s.stored().outbox.length;
 await s.press(s.btn('فتح واتساب',s.row(w1)));assert.ok(await until(()=>s.stored().outbox.length===q0+1));
 let op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload],['wa.mark',{id:w1,status:'opened'}]);
 assert.equal(s.w.__opened.at(-1),'https://wa.me/9647902223141?text='+encodeURIComponent('شكراً لتعاملكم يا زينب'));
 assert.ok(await until(()=>/فُتحت وتنتظر تأكيد الإرسال \(2\)/.test(s.sec('wa_o').textContent)&&/جاهزة للإرسال \(1\)/.test(s.sec('wa_q').textContent)),'moved to opened');
 await s.press(s.btn('إعادة الفتح',s.row(w1)));assert.equal(s.w.__opened.length,2);await wait(150);assert.equal(s.stored().outbox.length,q0+1,'reopening queues nothing');
 await s.press(s.btn('إهمال',s.row(w2)));assert.ok(await until(()=>s.row(w2)===null));op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload],['wa.mark',{id:w2,status:'dismissed'}]);
 assert.ok(/لا رسائل بانتظار الإرسال/.test(s.sec('wa_q').textContent));
 await s.press(s.btn('تم الإرسال ✓',s.row(w3)));assert.ok(await until(()=>s.sec('wa_l').textContent.includes('زينب عبد الله · عرض قطعة جديدة')),'into the log');
 op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload],['wa.mark',{id:w3,status:'sent'}]);
 assert.deepEqual(s.stored().auL.slice(0,3).map(a=>a.det),['تم الإرسال','أُهملت','فُتح واتساب'],'the device log as waOpen and waMark');
 // 3) التذكيرات المقترحة
 const q1=s.stored().outbox.length;await s.press(s.btn('تجهيز وفتح واتساب',s.$(`[data-sg="${amL}"]`)));
 assert.ok(await until(()=>/لا يوجد رقم واتساب لهذا الزبون — أضفه أولاً/.test(s.text())));assert.equal(s.stored().outbox.length,q1,'nothing queued without a number');
 await s.press(s.btn('تجهيز وفتح واتساب',s.$(`[data-sg="${amD}"]`)));assert.ok(await until(()=>s.stored().outbox.length===q1+2));
 const [wq,wm]=s.stored().outbox.slice(-2);assert.deepEqual([wq.type,wq.payload.phone,wq.payload.kind,wq.payload.ref,wm.type,wm.payload],['wa.queue','9647701112233','amanat_due','am:'+amD+':amanat_due','wa.mark',{id:wq.payload.id,status:'opened'}]);
 assert.ok(wq.payload.text.includes('(خاتم)')&&wq.payload.text.includes(ymd(now)),wq.payload.text);assert.equal(s.w.__opened.at(-1),'https://wa.me/9647701112233?text='+encodeURIComponent(wq.payload.text));
 assert.ok(await until(()=>s.$(`[data-sg="${amD}"]`)===null&&/تذكيرات أمانات مقترحة \(2\)/.test(s.sec('wa_s').textContent)),'prepared: no longer suggested');
 assert.ok(/فُتح واتساب والرسالة جاهزة/.test(s.text()));
 // 4) إلى الخادم
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'sent');
 const sw=(await call('GET','/state',null,r.token)).wa,st=id=>(sw.find(x=>x.id===id)||{}).status;
 assert.deepEqual([st(w1),st(w2),st(w3),sw.find(x=>x.ref==='am:'+amD+':amanat_due').status],['opened','dismissed','sent','opened'],'on the server');
 assert.ok(await until(()=>/فُتحت وتنتظر تأكيد الإرسال \(2\)/.test(s.sec('wa_o').textContent)),'read back');s.w.close();
 // 5) رقم المدير، والرابط في ترويسة الزبائن بعدد ما ينتظر
 C.enqueue(ns,'settings.set',{manager_wa:'07709998877'});await C.pushAll(ns,napi);
 s=await screen(seedFor(r));assert.ok(await until(()=>/رقم المدير المعتمد: 07709998877/.test(s.text())),'the manager\'s number');s.w.close();
 s=await screen(seedFor(r),'/app/customers');assert.ok(await until(()=>s.stored().readSid===A));
 const link=()=>[...s.d.querySelectorAll('main a')].find(a=>/^رسائل واتساب/.test(a.textContent));assert.ok(await until(()=>link()&&link().textContent==='رسائل واتساب (2)'),'pending 0 + 2 suggestions: '+(link()&&link().textContent));
 assert.equal(link().getAttribute('href'),'/app/messages');s.w.close();
 // 6) البائع: لا شاشة ولا رابط
 s=await screen(seedFor(sl));assert.ok(await until(()=>/رسائل واتساب للمالك\./.test(s.text())));s.w.close();
 s=await screen(seedFor(sl),'/app/customers');assert.ok(await until(()=>s.stored().readSid===A));await wait(200);assert.ok(![...s.d.querySelectorAll('main a')].some(a=>/رسائل واتساب/.test(a.textContent)),'no link for the seller');s.w.close();
 // 7) قبل القراءة الأولى: لا أزرار
 s=await screen(seedFor(r,x=>{x.wa=[{id:w1,t:now,phone:'9647902223141',text:'x',kind:'thanks',status:'pending',by:'علي'}]}),'/app/messages',true);
 assert.ok(await until(()=>/لم تُقرأ بيانات المتجر على هذا الجهاز بعد/.test(s.text())&&s.row(w1)));assert.equal(s.btn('فتح واتساب'),undefined,'no buttons before the first read');s.w.close();
 srv.close();console.log('app-messages OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
