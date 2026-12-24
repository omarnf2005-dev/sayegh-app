// M3.7.2 (خطة M3.7، القرار 5): تبويب «الامتثال القانوني» في التقارير /app/reports في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/.
// يثبت: التبويبات الفرعية الستة، وسجل المبيعات من الخادم بمجموعه و«تصدير Excel» بأسطر lgCsv وتوقيعَي الطباعة، وسجل المشتريات (الكسر
// واستلامات الموردين في الفترة)، والعمليات الكبيرة «بحسب حد الهوية الحالي» والشارة، وGoAML: «تصدير» ملف JSON ومعه goaml.mark للمالك،
// و«تسجيل» برقم المرجع ورفضه فارغاً ثم حالته في الخادم، والأرشيف و«أرشفة الأشهر المغلقة الآن» للمالك، وPOS، و«يتطلب اتصالاً بالإنترنت»،
// وسطر «يحتاج انتباهك» إلى التبويب، والمحاسب بلا تسجيل ولا أرشفة.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,ResourceLoader}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),RP=require('../web/src/app/reports.ts'),FM=require('../web/src/app/format.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};

(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الامتثال',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const O={s:mem()};C.applyLogin(O.s,r);O.api=C.createApi((u,o)=>fetch(u,o),()=>C.load(O.s).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name,id={big:C.uid(),ring:C.uid()},sp=C.uid(),po=C.uid();
 C.enqueue(O.s,'price.set',{prices:{18:98000,21:121000,24:141000}});
 C.enqueue(O.s,'item.add',{item:{id:id.big,name:'سبيكة كبيرة',w:40,k:24,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(O.s,'item.add',{item:{id:id.ring,name:'خاتم',w:4,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(O.s,'sale',{item_ids:[id.big],pay:'cash',received:true});C.enqueue(O.s,'sale',{item_ids:[id.ring],pay:'card',card_no:'7-POS',received:true});
 C.enqueue(O.s,'scrap.buy',{w:2,k:21,price:111000,received:true});
 C.enqueue(O.s,'supplier.set',{id:sp,name:'مورد الامتثال',phone:'',notes:''});
 C.enqueue(O.s,'po.create',{id:po,supplier_id:sp,currency:'IQD',lines:[{w:10,k:21,origin:T,price:118000}],shipping:0,fees:0,due:FM.ymd(Date.now()+864e5)});
 C.enqueue(O.s,'po.receive',{po_id:po,items:[{id:C.uid(),name:'سبيكة مورد',w:10,k:21,origin:T,stamped:true,line:0}],close:true});
 const pr=await C.pushAll(O.s,O.api);assert.equal(pr.rejected.length,0,JSON.stringify(pr));
 const big=(await call('GET','/invoices',null,r.token)).rows.find(v=>v.lines[0].item.name==='سبيكة كبيرة').no;
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(seed,off=false,at='/app/reports')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__printed=0;w.__confirms=[];w.__yes=true;w.confirm=m=>{w.__confirms.push(m);return w.__yes};w.__calls=[];w.__csv=[];w.print=()=>{w.__printed++};
   w.Blob=class{constructor(p){w.__csv.push(p.join(''))}};w.URL.createObjectURL=()=>'blob:x';w.HTMLAnchorElement.prototype.click=function(){w.__dl=this.download};
   w.fetch=(u,o)=>{w.__calls.push(String(u));return w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=typeof q==='string'?$(q):q,P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d.querySelector('main'))=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t||b.firstChild&&b.firstChild.textContent===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const sec=()=>$('section[aria-label="الامتثال القانوني"]'),row=no=>$(`tr[data-no="${no}"]`);
  const sub=async t=>{await press(btn(t,sec()));await wait(50)};
  return {w,d,$,set,click,press,btn,stored,sec,row,sub,text:()=>$('main').textContent}};
 const p=RP.periodOf('today'),lim=4000*1310;

 // 1) المالك: الشارة «بحسب حد الهوية الحالي»، وسطر «يحتاج انتباهك» يفتح التبويب
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.$('section[aria-label="المجاميع"]')),'read');
 const tab=()=>[...s.d.querySelectorAll('[role=tab]')].find(b=>b.textContent.startsWith('الامتثال القانوني'));
 assert.ok(await until(()=>tab().querySelector('span')),'the badge');assert.equal(tab().querySelector('span').textContent,'1');
 assert.equal(tab().querySelector('span').getAttribute('aria-label'),'1 عملية فوق الحد بلا حالة GoAML بحسب حد الهوية الحالي');
 const a=[...s.d.querySelectorAll('section[aria-labelledby="rp_a"] li')].at(-1);assert.equal(a.firstChild.textContent,'1 بيع فوق حد الهوية بلا هوية (بحسب الحد الحالي)');
 await s.press(s.btn('الامتثال',a));assert.ok(await until(()=>s.sec()),'opens the tab');assert.equal(s.d.querySelector('[role=tab][aria-selected=true]').firstChild.textContent,'الامتثال القانوني');
 // 2) سجل المبيعات من الخادم، والتصدير والطباعة
 assert.deepEqual([...s.sec().querySelectorAll('[role=group] button')].map(b=>b.firstChild.textContent),['سجل المبيعات','سجل المشتريات','العمليات الكبيرة','GoAML','الأرشيف','POS']);
 assert.ok(await until(()=>s.sec().querySelectorAll('tbody tr').length===2),'two sales');
 const rows=(await call('GET',RP.invoicesUrl(p),null,r.token)).rows,sl=rows.filter(v=>v.type==='sale');
 assert.ok(s.w.__calls.includes(RP.invoicesUrl(p)),'from the server, as the old one');
 assert.deepEqual([...s.sec().querySelectorAll('tbody tr')].map(t=>t.children[0].textContent).sort(),sl.map(v=>v.no).sort());
 assert.deepEqual(sl.map(v=>[...s.sec().querySelectorAll('tbody tr')].find(t=>t.children[0].textContent===v.no).children[4].textContent).sort(),sl.map(v=>v.pay==='card'?'POS':'نقد').sort(),'cash or POS');
 assert.ok(s.sec().textContent.includes('عدد الفواتير2')&&s.sec().textContent.includes('الإجمالي'+FM.f(sl.reduce((x,v)=>x+v.total,0))+' د.ع'));
 assert.ok(s.sec().textContent.includes('مجوهرات الامتثال · سجل المبيعات')&&s.sec().textContent.includes(`الفترة ${p.from} إلى ${p.to}`));
 assert.ok(s.sec().textContent.includes('توقيع المدير: ____________')&&s.sec().querySelector('.print-only').textContent.includes('بواسطة أحمد'),'the signatures and who printed, for print only');
 await s.press(s.btn('تصدير Excel',s.sec()));assert.equal(s.w.__csv.at(-1),RP.csvText(RP.LG_HEAD,RP.lgLines(rows)));assert.equal(s.w.__dl,RP.csvName(p,true));
 await s.press(s.btn('طباعة / PDF',s.sec()));assert.equal(s.w.__printed,1);
 // 3) سجل المشتريات: الكسر واستلام المورد
 await s.sub('سجل المشتريات');assert.ok(await until(()=>s.sec().textContent.includes('سبيكة')||s.sec().textContent.includes('مورد الامتثال')));
 assert.ok(await until(()=>s.sec().textContent.includes('مورد الامتثال')&&s.sec().textContent.includes('10 غ')),'the supplier receipt in the period');
 assert.ok(s.sec().textContent.includes('كسر ع21')&&s.sec().textContent.includes('2 غ'),'the scrap bought');
 // 4) العمليات الكبيرة: الحد الحالي، وفوق الحد
 await s.sub('العمليات الكبيرة');assert.ok(await until(()=>s.row(big)));
 assert.ok(s.sec().textContent.includes(`الحد القانوني الحالي: ${FM.f(lim)} د.ع (4,000$). تظهر العمليات فوق الحد بحسب حد الهوية الحالي`));
 assert.equal(s.row(big).children[6].textContent,'نعم');assert.equal(s.row(big).children[7].textContent,'—');assert.equal(s.sec().querySelectorAll('tbody tr').length,1,'only the one over the limit');
 assert.equal(s.btn('تصدير',s.row(big)),undefined,'no export column here');
 // 5) GoAML: «تسجيل» فارغاً مرفوض، و«تصدير» ملف JSON وحالته للمالك دون الانتظار
 await s.sub('GoAML');assert.ok(await until(()=>s.row(big)&&s.btn('تصدير',s.row(big))));
 assert.ok(s.sec().textContent.includes('التكامل المباشر (API) مع GoAML يحتاج اعتماداً من الجهة المنظِّمة'),'what export and register do');
 await s.press(s.btn('تسجيل',s.row(big)));assert.equal(s.row(big).querySelector('[role=alert]').textContent,'أدخل رقم المرجع من منصة GoAML');assert.equal(C.mine(s.stored()).length,0);
 await s.press(s.btn('تصدير',s.row(big)));assert.ok(await until(()=>s.w.__dl==='goaml-'+big+'.json'),'the file');
 const j=JSON.parse(s.w.__csv.at(-1));assert.deepEqual([j.format,j.transaction.reference,j.transaction.amount],['dhahab-goaml-entry-v1',big,sl.find(v=>v.no===big).total]);
 assert.ok(/صُدِّرت بيانات العملية/.test(s.sec().textContent));
 assert.ok(await until(async()=>(await call('GET',RP.largeUrl(p),null,r.token)).rows.find(v=>v.no===big).goaml?.status==='exported'),'exported on the server');
 assert.ok(await until(()=>s.row(big).children[7].textContent==='صُدِّر'&&!tab().querySelector('span')),'read again: no badge');
 s.set(s.row(big).querySelector('input'),' GA-77 ');s.w.__yes=false;await s.press(s.btn('تسجيل',s.row(big)));
 assert.equal(s.w.__confirms.at(-1),RP.goamlConfirm(big,'GA-77'),'asked first, with the reference');await wait(200);assert.equal(C.mine(s.stored()).length,0,'declined: nothing queued');assert.equal(s.row(big).children[7].textContent,'صُدِّر');
 s.w.__yes=true;s.w.__off=true;await s.press(s.btn('تسجيل',s.row(big)));
 assert.ok(await until(()=>s.row(big).children[7].textContent==='بانتظار المزامنة'),'queued at once');
 assert.deepEqual(C.mine(s.stored()).map(o=>[o.type,o.payload]),[['goaml.mark',{invoice_no:big,status:'reported',ref:'GA-77'}]]);
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));
 assert.ok(await until(async()=>(await call('GET',RP.largeUrl(p),null,r.token)).rows.find(v=>v.no===big).goaml?.ref==='GA-77'),'reported on the server');
 // 6) الأرشيف وPOS
 await s.sub('الأرشيف');assert.ok(await until(()=>/لا أرشيف بعد/.test(s.sec().textContent)));
 s.w.__yes=false;const runs=()=>s.w.__calls.filter(u=>u==='/archive/run').length;await s.press(s.btn('أرشفة الأشهر المغلقة الآن',s.sec()));
 assert.equal(s.w.__confirms.at(-1),RP.archiveConfirm(),'asked first, with the months');await wait(200);assert.equal(runs(),0,'declined: no request');
 s.w.__yes=true;await s.press(s.btn('أرشفة الأشهر المغلقة الآن',s.sec()));assert.ok(await until(()=>/أُنشئ 0 أرشيف جديد/.test(s.sec().textContent)));assert.equal(runs(),1);
 await s.sub('POS');await s.press(s.btn('عرض آخر الإشعارات',s.sec()));assert.ok(await until(()=>/لا إشعارات/.test(s.sec().textContent)));
 assert.ok(s.sec().textContent.includes(base+'/pos/webhook'));
 // 7) جواب قديم لا يكتب فوق فترة أحدث
 const slow=s.w.fetch,sept=RP.periodOf('custom',0,'2025-09-01','2025-09-30');s.w.fetch=(u,o)=>String(u)===RP.invoicesUrl(sept)?new Promise(res=>setTimeout(()=>res(new Response(JSON.stringify({rows:sl}),{status:200,headers:{'content-type':'application/json'}})),700)):slow(u,o);
 await s.sub('سجل المبيعات');await s.press(s.btn('فترة مخصّصة',s.d));s.set('#rp_f','2025-09-01');s.set('#rp_t','2025-09-30');await s.press(s.btn('عرض',s.d));await wait(100);
 s.set('#rp_f','2025-10-01');s.set('#rp_t','2025-10-31');await s.press(s.btn('عرض',s.d));
 assert.ok(await until(()=>s.sec()&&s.sec().textContent.includes('عدد الفواتير0')));await wait(900);
 assert.ok(s.sec().textContent.includes('عدد الفواتير0')&&s.sec().textContent.includes('الفترة 2025-10-01 إلى 2025-10-31'),'the late answer for September is dropped');s.w.fetch=slow;
 // 8) دون اتصال: الرسالة
 s.w.__off=true;await s.press(s.btn('اليوم',s.d));assert.ok(await until(()=>/يتطلب اتصالاً بالإنترنت/.test(s.sec().textContent)),'offline');s.w.close();

 // 9) المحاسب: «تصدير» بلا «تسجيل» ولا أرشفة
 s=await screen(seedFor(ac));assert.ok(await until(()=>s.stored().readSid===A&&tab()));
 await s.press(tab());assert.ok(await until(()=>s.sec()));await s.sub('GoAML');assert.ok(await until(()=>s.row(big)&&s.btn('تصدير',s.row(big))));
 assert.equal(s.btn('تسجيل',s.row(big)),undefined);assert.equal(s.row(big).querySelector('input'),null);assert.equal(s.row(big).children[7].textContent,'سُجِّل GA-77');
 await s.press(s.btn('تصدير',s.row(big)));assert.ok(await until(()=>s.w.__dl==='goaml-'+big+'.json'));await wait(300);assert.equal(C.mine(s.stored()).length,0,'no mark for the accountant');
 await s.sub('الأرشيف');assert.ok(await until(()=>/لا أرشيف بعد/.test(s.sec().textContent)));assert.equal(s.btn('أرشفة الأشهر المغلقة الآن',s.sec()),undefined);s.w.close();

 srv.close();console.log('app-compliance OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
