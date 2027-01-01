// M3.7.1 (خطة M3.7): التقارير /app/reports في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: «اليوم» افتراضياً من الجهاز
// والبطاقات الأربع وحسب العيار وحسب المنشأ بأرقام reports.ts وبالدينار كاملاً، و«يحتاج انتباهك» وروابطه، وشريط مطابقة الصندوق وتبويبها،
// و«تصدير Excel» بأسطر csv() و«طباعة» برأس المتجر والفترة، و«هذا الشهر» من /invoices، والفترة المخصّصة ورفضها قبل أي طلب ورسالة الاتصال،
// وحد الألف، والقبض غير المؤكد و«تمت المراجعة» للمالك دون اتصال ثم في الخادم، والمحاولات بنوعها، وتبويب التدقيق إلى القديمة حتى M3.7.3
// (والامتثال في e2e/app-compliance.js منذ M3.7.2)، والمحاسب بلا أزرار، والبائع بلا تقارير ولا طلب.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),RP=require('../web/src/app/reports.ts'),FM=require('../web/src/app/format.ts'),I=require('../web/src/app/items.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};

(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات التقارير',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const client=x=>{const s=mem();C.applyLogin(s,x);return {s,api:C.createApi((u,o)=>fetch(u,o),()=>C.load(s).auth.token,base)}};
 const O=client(r),T=(await call('GET','/state',null,r.token)).origins[0].name,id={ring:C.uid(),neck:C.uid(),ear:C.uid(),bar:C.uid()};
 C.enqueue(O.s,'price.set',{prices:{18:98000,21:121000,24:141000}});C.enqueue(O.s,'wage.set',{origin:T,k:21,fee:5000});
 C.enqueue(O.s,'item.add',{item:{id:id.ring,name:'خاتم "التقارير"',w:4,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(O.s,'item.add',{item:{id:id.neck,name:'قلادة التقارير',w:10.5,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(O.s,'item.add',{item:{id:id.ear,name:'حلق التقارير',w:3,k:18,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(O.s,'item.add',{item:{id:id.bar,name:'سبيكة غير موسومة',w:2,k:24,origin:T,stamped:false,status:'جديد',note:''}});
 C.enqueue(O.s,'sale',{item_ids:[id.ring],pay:'cash',received:true});C.enqueue(O.s,'sale',{item_ids:[id.neck],pay:'card',card_no:'55-POS',received:true});
 C.enqueue(O.s,'scrap.buy',{w:2,k:21,price:111000,received:true});
 C.enqueue(O.s,'attempt.log',{kind:'abandoned',detail:'خاتم بلا قبض'});C.enqueue(O.s,'attempt.log',{kind:'later',detail:'طلب تقسيط'});C.enqueue(O.s,'attempt.log',{kind:'blocked_item',detail:'قطعة محجوزة'});
 assert.equal((await C.pushAll(O.s,O.api)).applied,12);
 const Se=client(se);C.enqueue(Se.s,'sale',{item_ids:[id.ear],pay:'cash',received:true});assert.equal((await C.pushAll(Se.s,Se.api)).applied,1);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,off=false,at='/app/reports')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__printed=0;w.__calls=[];w.__inv=null;w.__au=null;w.__csv=[];w.print=()=>{w.__printed++};
   w.Blob=class{constructor(p){w.__csv.push(p.join(''))}};w.URL.createObjectURL=()=>'blob:x';w.HTMLAnchorElement.prototype.click=function(){w.__dl=this.download};
   w.fetch=(u,o)=>{w.__calls.push(String(u));if(w.__off)return Promise.reject(new TypeError('offline'));
    if(w.__au&&String(u).startsWith('/audit?from'))return Promise.resolve(new Response(JSON.stringify({rows:w.__au}),{status:200,headers:{'content-type':'application/json'}}));
    if(w.__inv&&String(u).startsWith('/invoices?from'))return Promise.resolve(new Response(JSON.stringify({rows:w.__inv}),{status:200,headers:{'content-type':'application/json'}}));
    return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d.querySelector('main'))=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const card=k=>[...d.querySelectorAll('section[aria-label="المجاميع"] > div')].find(c=>c.firstChild.textContent===k);
  const attn=()=>[...d.querySelectorAll('section[aria-labelledby="rp_a"] li')].map(l=>l.textContent);
  return {w,d,$,set,click,press,btn,stored,card,attn,text:()=>$('main').textContent}};

 // 1) المالك: «اليوم» من الجهاز بعد القراءة، بأرقام reports.ts
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.stored().invS.length===4&&s.card('المبيعات')),'read');
 assert.equal(s.d.querySelector('[aria-current=page]').textContent,'التقارير','the reports section (M3.7.4)');
 assert.equal(s.d.querySelector('[role=group] [aria-pressed=true]').textContent,'اليوم');
 let p=RP.periodOf('today'),inv=RP.localInvoices(s.stored(),p),x=RP.sales(inv);
 assert.deepEqual([x.n,x.scrap.n],[3,1],'three sales and the scrap today');
 assert.equal(s.card('المبيعات').textContent,'المبيعات'+FM.f(x.total)+' د.ع'+x.n+' فاتورة');
 assert.equal(s.card('الذهب المباع').textContent,'الذهب المباع'+I.g(x.w)+' غ'+I.mq(s.stored(),x.w)+' مثقال');
 assert.equal(s.card('مصنعية محصّلة').textContent,'مصنعية محصّلة'+FM.f(x.wage)+RP.pct(x.wage,x.total)+'% من المبيعات');
 assert.equal(s.card('كسر مُشترى (عقود منفصلة)').textContent,'كسر مُشترى (عقود منفصلة)'+FM.f(x.scrap.paid)+'2 غ · 1 عملية');
 assert.deepEqual([...s.d.querySelectorAll('li[data-k]')].map(l=>[l.dataset.k,l.querySelector('b').textContent]),x.byK.map(a=>[a.key,FM.f(a.total)]),'by carat, the dinar in full');
 assert.deepEqual([...s.d.querySelectorAll('tr[data-o]')].map(t=>[...t.children].map(c=>c.textContent)),x.byO.map(a=>[a.key,String(a.n),I.g(a.w),FM.f(a.total)]));
 assert.ok(!/مليون/.test(s.text()),'no millions');
 const c=RP.cashUp(x);
 assert.ok(s.$('section[aria-label="مطابقة الصندوق"]').textContent.includes(`النقد المتوقع ${FM.f(c.net)} · البطاقة ${FM.f(c.card)} · المدفوع للكسر ${FM.f(c.scrap)}`));
 // «يحتاج انتباهك»: غير الموسومة برابط المخزون، والمحاولة، والقبض غير المؤكد، ولا بيع فوق الحد
 assert.deepEqual(s.attn(),['1 قطعة غير موسومةإدخال الوسمة','2 محاولة ممنوعة في الفترةعرض','1 قبض غير مؤكد بانتظار المراجعةمراجعة','لا بيع فوق حد الهوية في الفترة✓']);
 assert.equal(s.d.querySelector('section[aria-labelledby="rp_a"] a').getAttribute('href'),'/app/inventory?f=unstamped');
 assert.ok(/محاولات العمليات المشبوهة في الفترة \(2\)/.test(s.text())&&s.$('#rp_at').textContent.includes('بيع آجل/تقسيط'));
 assert.deepEqual([...s.$('#rp_af').options].map(o=>o.textContent).sort(),['بيع آجل/تقسيط','قطعة غير متاحة','كل الأنواع'].sort());
 s.set('#rp_af','قطعة غير متاحة');assert.ok(await until(()=>/في الفترة \(1\)/.test(s.$('#rp_at').textContent)&&!s.$('#rp_at li').textContent.includes('بيع آجل')),'filtered by kind');s.set('#rp_af','');
 assert.equal(s.$('li[data-k] i').style.width,'60%','the largest value has the widest bar');
 // تصدير Excel بأسطر csv() وطباعة برأس المتجر والفترة
 await s.press(s.btn('تصدير Excel',s.d));assert.equal(s.w.__csv[0],RP.csvText(RP.CSV_HEAD,RP.csvLines(inv)));assert.equal(s.w.__dl,RP.csvName(p));
 assert.ok(s.w.__csv[0].includes('"خاتم ""التقارير"""'),'quotes doubled');
 await s.press(s.btn('طباعة',s.d));assert.equal(s.w.__printed,1);
 const head=s.$('.print-area > p').textContent;assert.ok(head.startsWith('مجوهرات التقارير · تقرير المبيعات · '+FM.dt(Date.now()))&&head.includes('بواسطة أحمد'),head);
 // تبويب مطابقة الصندوق
 await s.press(s.btn('مطابقة الصندوق',s.d));assert.ok(await until(()=>s.$('section[aria-labelledby="rp_c"]')));
 assert.equal(s.d.querySelector('[role=tab][aria-selected=true]').textContent,'مطابقة الصندوق');
 const cash=s.$('section[aria-labelledby="rp_c"]').textContent;
 for(const [k,v] of [['مبيعات نقدية',c.cash],['المدفوع نقداً لشراء الكسر',c.scrap],['النقد المتوقع في الصندوق',c.net],['مبيعات البطاقة (POS)',c.card]])assert.ok(cash.includes(k+FM.f(v)+' د.ع'),k);
 assert.ok(!s.btn('ابدأ المطابقة',s.d),'no counting the till');assert.ok(s.$('.print-area').textContent.includes('مطابقة الصندوق · '));
 await s.press(s.btn('المبيعات',s.d));assert.ok(await until(()=>s.card('المبيعات')));
 // التبويبات الأربعة داخل الشاشة منذ M3.7.3، ولا رابط إلى القديمة
 assert.deepEqual([...s.d.querySelectorAll('nav[aria-label="التقارير"] [role=tab]')].map(b=>b.firstChild.textContent),['المبيعات','الامتثال القانوني','سجل التدقيق','مطابقة الصندوق']);assert.equal(s.d.querySelectorAll('nav[aria-label="التقارير"] a').length,0);
 assert.ok(!s.w.__calls.some(u=>u.startsWith('/invoices?from')),'today needs no request');

 // 2) «تمت المراجعة» دون اتصال ثم في الخادم
 s.w.__off=true;const unc=s.$('#rp_unc li[data-seq]'),seq=+unc.dataset.seq;
 await s.press(s.btn('تمت المراجعة',unc));assert.ok(await until(()=>/تمت المراجعة ✓/.test(s.$('#rp_unc').textContent)),'marked at once');
 assert.deepEqual(C.mine(s.stored()).map(o=>[o.type,o.payload]),[['review.mark',{seq}]]);
 assert.ok(/0 بانتظار المراجعة/.test(s.text())&&s.attn()[2]==='لا قبض غير مؤكد✓');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));
 assert.ok(await until(async()=>!C.mine(s.stored()).length&&(await call('GET','/audit?limit=50',null,r.token)).rows.find(a=>a.seq===seq).reviewed),'reviewed on the server');
 s.w.close();

 // 3) «هذا الشهر» من الخادم، والفترة المخصّصة ورفضها ورسالة الاتصال، وحد الألف
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.card('المبيعات')));
 const mp=RP.periodOf('month'),local=RP.onDevice(mp);
 await s.press(s.btn('هذا الشهر',s.d));assert.equal(s.d.querySelector('[role=group] [aria-pressed=true]').textContent,'هذا الشهر');
 if(!local){assert.ok(await until(()=>s.w.__calls.includes(RP.invoicesUrl(mp))&&s.card('المبيعات')),'from the server');}
 assert.ok(await until(()=>s.card('المبيعات').textContent.includes(FM.f(x.total+0))),'the month holds today\'s sales');
 await s.press(s.btn('فترة مخصّصة',s.d));assert.ok(await until(()=>s.$('#rp_f')));assert.ok(/اختر تاريخَي البداية والنهاية ثم «عرض»/.test(s.text()));
 assert.ok(s.btn('تصدير Excel',s.d).disabled,'nothing to export yet');
 const n0=s.w.__calls.length;
 s.set('#rp_f','2025-06-02');s.set('#rp_t','2025-06-01');await s.press(s.btn('عرض'));assert.equal(s.$('#rp_perr').textContent,'تاريخ البداية بعد تاريخ النهاية');
 s.set('#rp_t','');await s.press(s.btn('عرض'));assert.equal(s.$('#rp_perr').textContent,'أدخل تاريخَي البداية والنهاية');
 s.set('#rp_f','2024-01-01');s.set('#rp_t','2025-06-01');await s.press(s.btn('عرض'));assert.equal(s.$('#rp_perr').textContent,'الفترة أطول من سنة');
 assert.equal(s.w.__calls.length,n0,'no request before the period is valid');
 s.set('#rp_f','2025-06-01');s.set('#rp_t','2025-06-30');await s.press(s.btn('عرض'));
 const cp=RP.periodOf('custom',Date.now(),'2025-06-01','2025-06-30');
 assert.ok(await until(()=>s.w.__calls.includes(RP.invoicesUrl(cp))&&s.card('المبيعات')),'an older range from the server');
 assert.ok(s.card('المبيعات').textContent.includes('0 فاتورة')&&/لا مبيعات/.test(s.text())&&s.$('.print-area > p').textContent.includes('01/06/2025 إلى 30/06/2025'));
 s.w.__off=true;s.set('#rp_f','2025-07-01');s.set('#rp_t','2025-07-31');await s.press(s.btn('عرض'));
 assert.ok(await until(()=>/عرض فترة أقدم من 7 أيام يتطلب اتصالاً بالإنترنت/.test(s.text())),'offline: the old message');assert.ok(!s.card('المبيعات'));
 s.w.__off=false;await s.press(s.btn('اليوم',s.d));await s.press(s.btn('فترة مخصّصة',s.d));assert.ok(await until(()=>/اختر تاريخَي البداية والنهاية ثم «عرض»/.test(s.text())),'back to today forgets the range');
 const one=s.stored().invS.find(v=>v.type==='sale');s.w.__inv=Array.from({length:1000},(_,i)=>({...one,no:'S-'+i}));
 s.set('#rp_f','2025-08-01');s.set('#rp_t','2025-08-31');await s.press(s.btn('عرض'));
 assert.ok(await until(()=>/تعرض الأرقام أول 1000 فاتورة في الفترة فقط\. اختر فترة أقصر\./.test(s.text())&&s.card('المبيعات').textContent.includes('1000 فاتورة')),'at the server\'s limit');
 await s.press(s.btn('تصدير Excel',s.d));const lastCsv=s.w.__csv.at(-1).split('\n');assert.equal(lastCsv.at(-1),'"تنبيه: '+RP.CAP_NOTE+'"','the export says it too');assert.equal(lastCsv.length,1002,'the head, a line for each of the 1000, and the note');
 assert.ok(s.$('.print-area').textContent.includes(RP.CAP_NOTE),'and the print');
 await s.press(s.btn('مطابقة الصندوق',s.d));assert.ok(await until(()=>s.$('section[aria-labelledby="rp_c"]')));assert.ok(s.$('.print-area').textContent.includes(RP.CAP_NOTE),'the cash reconciliation says it: its cash is cut');
 await s.press(s.btn('المبيعات',s.d));assert.ok(await until(()=>s.card('المبيعات')));
 s.w.__inv=s.w.__inv.slice(1);s.set('#rp_t','2025-08-30');await s.press(s.btn('عرض'));
 assert.ok(await until(()=>s.card('المبيعات')&&s.card('المبيعات').textContent.includes('999 فاتورة')));assert.ok(!/أول 1000 فاتورة/.test(s.text()),'under the limit');
 await s.press(s.btn('تصدير Excel',s.d));assert.ok(!s.w.__csv.at(-1).includes(RP.CAP_NOTE)&&s.w.__csv.at(-1).split('\n').length===1000,'no note under the limit');
 s.w.close();

 // 3ب) سجل التدقيق (M3.7.3): من الخادم للفترة، والمعلّقة فوقها، والتصفية، و«عرض» المحاولات، ودون اتصال، وحد الخادم
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.card('المبيعات')));
 const at=[...s.d.querySelectorAll('section[aria-labelledby="rp_a"] li')][1];await s.press(s.btn('عرض',at));
 assert.ok(await until(()=>s.$('section[aria-labelledby="au_t"]')&&s.d.querySelectorAll('section[aria-labelledby="au_t"] tbody tr[data-seq]').length),'the attempts open the audit log');
 assert.equal(s.d.querySelector('[role=tab][aria-selected=true]').textContent,'سجل التدقيق');assert.equal(s.$('#au_type').value,'محاولة منع','filtered by the attempts');
 const au=(await call('GET',`/audit?from=${RP.rangeMs(p).from}&to=${RP.rangeMs(p).to}&limit=500`,null,r.token)).rows;
 assert.ok(s.w.__calls.includes(`/audit?from=${RP.rangeMs(p).from}&to=${RP.rangeMs(p).to}&limit=500`),'the period from the server');
 const rowsAu=()=>[...s.d.querySelectorAll('section[aria-labelledby="au_t"] tbody tr')].map(t=>[...t.children].map(c=>c.textContent));
 assert.deepEqual(rowsAu(),au.filter(a=>a.type==='محاولة منع').map(a=>[FM.dt(a.t)+' '+FM.tm(a.t),a.type,a.user,a.det]));
 assert.ok(s.$('section[aria-labelledby="au_t"]').textContent.includes('للإضافة فقط — لا حذف ولا تعديل'));
 s.set('#au_type','');assert.ok(await until(()=>rowsAu().length===au.length));assert.ok(s.text().includes(au.length+' سجل (يُعرض أحدث 200).'));
 s.set('#au_user','علي');assert.ok(await until(()=>rowsAu().every(r=>r[2]==='علي')&&rowsAu().length===au.filter(a=>a.user==='علي').length&&rowsAu().length>0),'by user');s.set('#au_user','');
 s.w.__off=true;
 await s.press(s.btn('مطابقة الصندوق',s.d));await s.press(s.btn('سجل التدقيق',s.d));
 assert.ok(await until(()=>/تعذّر القراءة من الخادم \(يتطلب اتصالاً بالإنترنت\): يعرض السجل آخر ما قرأه هذا الجهاز وحده\./.test(s.text())),'offline: the device\'s own');
 assert.ok(rowsAu().length>0,'what the device read');
 s.w.__off=false;s.w.__au=Array.from({length:500},(_,i)=>({seq:i+1,t:Date.now()-i,type:'بيع',user:'أحمد',det:'x'}));
 await s.press(s.btn('المبيعات',s.d));await s.press(s.btn('سجل التدقيق',s.d));
 assert.ok(await until(()=>/يعرض السجل أحدث 500 سجل في الفترة فقط\. اختر فترة أقصر\./.test(s.text())&&s.text().includes('500 سجل (يُعرض أحدث 200).')),'at the server\'s limit');
 assert.equal(rowsAu().length,200);s.w.__au=null;
 await s.press(s.btn('فترة مخصّصة',s.d));s.set('#rp_f','2025-06-01');s.set('#rp_t','2025-06-30');await s.press(s.btn('عرض'));
 assert.ok(await until(()=>/لا سجلات في الفترة/.test(s.text())),'an older range: nothing then');s.w.close();
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A));s.w.__off=true;
 C.enqueue({getItem:k=>s.w.localStorage.getItem(k),setItem:(k,v)=>s.w.localStorage.setItem(k,v)},'price.set',{prices:{21:121500}});s.w.dispatchEvent(new s.w.Event('dhahab:store'));
 await s.press(s.btn('سجل التدقيق',s.d));assert.ok(await until(()=>rowsAu().length&&rowsAu()[0][1]==='تحديث سعربانتظار المزامنة'),'the queued one first, waiting to sync');s.w.close();


 // 4) المحاسب يرى بلا «تمت المراجعة»، والبائع بلا تقارير ولا طلب
 C.enqueue(O.s,'attempt.log',{kind:'abandoned',detail:'قبض آخر'});await C.pushAll(O.s,O.api);
 s=await screen(seedFor(ac));assert.ok(await until(()=>s.stored().readSid===A&&s.card('المبيعات')&&s.$('#rp_unc li[data-seq]')));
 assert.ok(s.card('المبيعات').textContent.includes(x.n+' فاتورة'));assert.equal(s.btn('تمت المراجعة'),undefined,'no review for the accountant');
 assert.ok(/بانتظار المراجعة/.test(s.$('#rp_unc').textContent)&&s.btn('تصدير Excel',s.d));s.w.close();
 s=await screen(seedFor(se));await wait(500);
 assert.ok(/التقارير للمالك والمحاسب ومدير الفرع\./.test(s.text())&&!s.card('المبيعات'),'the link opened directly');
 assert.ok(await until(()=>s.d.querySelector('nav[aria-label=الأقسام] a')));assert.ok(![...s.d.querySelectorAll('nav[aria-label=الأقسام] a')].some(a=>a.textContent==='التقارير'),'no reports section for the seller, as the old one');assert.ok(!s.w.__calls.some(u=>u.startsWith('/invoices?from')),'no request for the seller');s.w.close();

 // 5) جواب قديم لا يكتب فوق فترة أحدث، وتنبيه ما قبل القراءة الأولى
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.card('المبيعات')));
 const slow=s.w.fetch;s.w.fetch=(u,o)=>String(u).includes('from='+RP.rangeMs(RP.periodOf('custom',0,'2025-09-01','2025-09-30')).from)?new Promise(res=>setTimeout(()=>res(new Response(JSON.stringify({rows:Array.from({length:7},()=>one)}),{status:200,headers:{'content-type':'application/json'}})),700)):slow(u,o);
 await s.press(s.btn('فترة مخصّصة',s.d));s.set('#rp_f','2025-09-01');s.set('#rp_t','2025-09-30');await s.press(s.btn('عرض'));await wait(100);
 s.set('#rp_f','2025-10-01');s.set('#rp_t','2025-10-31');await s.press(s.btn('عرض'));
 assert.ok(await until(()=>s.card('المبيعات')&&s.card('المبيعات').textContent.includes('0 فاتورة')));await wait(900);
 assert.ok(s.card('المبيعات').textContent.includes('0 فاتورة')&&s.$('.print-area > p').textContent.includes('01/10/2025'),'the late answer for September is dropped');s.w.close();
 s=await screen(seedFor(r),true);await wait(300);assert.ok(/لم تُقرأ بيانات المتجر على هذا الجهاز بعد/.test(s.text()),'before the first read');s.w.close();

 // 6) INV.4b: المردود نقداً لمرتجع البيع يُطرح من النقد المتوقع، ومبيعات الفترة كما هي، ودون اتصال يقال إنه لم يُطرح
 const ringInv=(await call('GET','/invoices?op=1',null,r.token)).rows.find(v=>v.type==='sale'&&JSON.stringify(v.lines).includes(id.ring));
 C.enqueue(O.s,'sale.return',{invoice_id:'inv-'+ringInv.op_id,item_ids:[id.ring]});const pr=await C.pushAll(O.s,O.api);assert.equal(pr.applied,1,JSON.stringify(pr));
 const back=(await call('GET','/returns',null,r.token)).rows;assert.deepEqual([back.length,back[0].total,back[0].invoice_no],[1,ringInv.total,ringInv.no]);
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.card('المبيعات')));
 assert.ok(await until(()=>s.$('section[aria-label="مطابقة الصندوق"]').textContent.includes(' · المردود لمرتجعات البيع '+FM.f(ringInv.total))),'the strip');
 const c2=RP.cashUp(x,ringInv.total);assert.equal(c2.net,c.net-ringInv.total);
 assert.ok(s.$('section[aria-label="مطابقة الصندوق"]').textContent.includes('النقد المتوقع '+FM.f(c2.net)+' · '),'the expected cash less the refund');
 assert.ok(s.card('المبيعات').textContent.includes(FM.f(x.total)),'the sales of the period as they were: the invoice is not touched');
 await s.press(s.btn('مطابقة الصندوق',s.d));assert.ok(await until(()=>s.$('section[aria-labelledby="rp_c"]')));
 const cash2=s.$('section[aria-labelledby="rp_c"]').textContent;
 assert.ok(cash2.includes('المردود نقداً لمرتجعات البيع (1 مرتجع)'+FM.f(ringInv.total)+' د.ع')&&cash2.includes('النقد المتوقع في الصندوق'+FM.f(c2.net)+' د.ع')&&cash2.includes('من فواتير الفترة ومرتجعاتها.'),cash2);
 assert.ok(s.w.__calls.includes(RP.returnsUrl(p)),'the returns of the period, by return time');s.w.close();
 s=await screen(seedFor(r),true);await s.press(s.btn('مطابقة الصندوق',s.d));
 assert.ok(await until(()=>s.$('section[aria-labelledby="rp_c"]')&&s.$('section[aria-labelledby="rp_c"]').textContent.includes(RP.NO_RET)),'offline: not subtracted, and it says so');
 assert.ok(!s.$('section[aria-labelledby="rp_c"]').textContent.includes('المردود نقداً'),'no refund line it could not read');s.w.close();

 srv.close();console.log('app-reports OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
