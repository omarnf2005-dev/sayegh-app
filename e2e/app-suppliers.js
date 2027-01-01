// M3.6.1 (خطة M3.6): شاشة الموردين والمشتريات /app/suppliers في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: القراءة
// من /ops/overview عند الفتح، وأوامر الشراء بحالتها وتأخّرها وبنودها والمستلَم من المطلوب، والموردين بمجاميع الخادم، والتقييم؛ ومورداً جديداً
// وأمر شراء جديداً دون اتصال ثم الخادم ورقمه، والشحن والرسوم والدفعة أعداداً صحيحة؛ والاستلام تحت الأمر بالفرق وسماح الخادم، والسطر الذي
// فيه اسم بلا وزن مرفوضاً بموضعه، والتأكيد والملاحظة فوق السماح، ثم الخادم؛ وكشف الحساب بمجاميع الخادم والطباعة والدفعة بانتظار المزامنة،
// و«أحدث الحركات فقط» عند حدّ القراءة (شرط المنسّق في القرار 7)؛ وخطأ القراءة؛ والمحاسب بلا كتابة، والبائع بلا شاشة ولا قراءة، ولا كتابة قبل
// القراءتين. ومنذ P4-U.4 «إرسال الأمر عبر واتساب» و«تذكير المورد عبر واتساب» للمالك (النص من القالب برقم الأمر وبنوده بلا سعر وموعده،
// والرقم رقم المورد المحفوظ، ورسالة حية واحدة تُعاد فتحاً، والتذكير للمتأخر وحده، والمورد بلا رقم مرفوض قبل الطابور برسالة الخادم، ثم الخادم
// بالمورد في الصف، واسم المورد في «رسائل واتساب»).
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),SP=require('../web/src/app/suppliers.ts'),FM=require('../web/src/app/format.ts'),{TPL_DEF}=require('../web/src/app/templates.ts'),{g}=require('../web/src/app/items.ts');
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الموردين',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const orgs=(await call('GET','/state',null,r.token)).origins.filter(o=>o.active).map(o=>o.name),org=orgs[0],org2=orgs[1]||orgs[0],day=864e5,now=Date.now();
 const s1=C.uid(),s0=C.uid(),p1=C.uid(),p2=C.uid();
 C.enqueue(ns,'supplier.set',{id:s1,name:'مورد دبي',phone:'971501234567',notes:''});C.enqueue(ns,'supplier.set',{id:s0,name:'مورد مغلق',phone:'',notes:''});C.enqueue(ns,'supplier.set',{id:s0,name:'مورد مغلق',phone:'',notes:'',active:false});
 C.enqueue(ns,'po.create',{id:p1,supplier_id:s1,currency:'USD',fx_rate:1310,lines:[{w:100,k:21,origin:org,price:70},{w:50,k:18,origin:org2,price:60}],shipping:50000,fees:0,due:ymd(now-3*day)});
 C.enqueue(ns,'po.create',{id:p2,supplier_id:s1,currency:'IQD',lines:[{w:20,k:21,origin:org,price:118000}],shipping:0,fees:0,due:ymd(now+9*day)});
 C.enqueue(ns,'po.receive',{po_id:p1,items:[{id:C.uid(),name:'سبيكة أولى',w:40,k:21,origin:org,stamped:true,line:0}],close:false});
 C.enqueue(ns,'supplier.pay',{id:C.uid(),supplier_id:s1,amount:1000000,note:'دفعة أولى'});
 const pr=await C.pushAll(ns,napi);assert.equal(pr.rejected.length,0,JSON.stringify(pr));
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,at='/app/suppliers',off=false)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__opsFail=false;w.__calls=[];w.__printed=0;w.print=()=>{w.__printed++};
   w.fetch=(u,o)=>{w.__calls.push(String(u));if(w.__off)return Promise.reject(new TypeError('offline'));
    if(w.__opsFail&&String(u).includes('/ops/overview'))return Promise.resolve(new Response(JSON.stringify({error:'X',message:'خطأ تجريبي'}),{status:500,headers:{'content-type':'application/json'}}));
    return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const po=id=>$(`li[data-po="${id}"]`),sp=id=>$(`li[data-sp="${id}"]`);
  const online=()=>{w.__off=false;w.dispatchEvent(new w.Event('online'))};
  return {w,d,$,set,click,press,btn,stored,po,sp,online,text:()=>$('main').textContent}};
 const cur=x=>String((x.st&&x.st.currency)||'د.ع'),money=(x,n)=>FM.f(n)+' '+cur(x);

 // 1) المالك: القراءة عند الفتح، والأوامر والموردون بمجاميع الخادم والتقييم
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.stored()._t_ops&&s.po(p2)),'read');
 assert.equal(s.$('h1').textContent,'الموردون والمشتريات');assert.ok(/آخر تحديث \d\d:\d\d/.test(s.text()),'the last read');
 let st=s.stored();const l1=s.po(p1).textContent,l2=s.po(p2).textContent;
 assert.ok(/^P/.test(s.po(p1).querySelector('b').textContent)&&l1.includes('مورد دبي')&&l1.includes('مستلم جزئياً')&&l1.includes('متأخر')&&l1.includes(`${org} ع21 100غ · ${org2} ع18 50غ · USD @1310 · مستلم 40/150غ · تسليم ${ymd(now-3*day)}`),l1);
 assert.ok(l2.includes('جديد')&&!l2.includes('متأخر')&&l2.includes('· IQD · مستلم 0/20غ'),l2);
 const ev1=st.ops.eval.suppliers.find(x=>x.id===s1);assert.deepEqual([ev1.payable,ev1.paid,ev1.balance],[Math.round(40*70*1310),1000000,Math.round(40*70*1310)-1000000],'the server\'s totals');
 assert.ok(s.sp(s1).textContent.includes(`المستحق ${money(st,ev1.payable)} · المدفوع ${money(st,1000000)} · الرصيد ${money(st,ev1.balance)}`)&&s.sp(s1).textContent.includes('971501234567'),s.sp(s1).textContent);
 assert.ok(s.sp(s0).textContent.includes('معطَّل'));assert.ok(s.text().includes('الموردون وكشف الحساب (2)'));
 const evRows=[...s.d.querySelectorAll('section[aria-labelledby="sp_et"] tbody tr')].map(t=>t.firstElementChild.textContent);
 assert.deepEqual(evRows,st.ops.eval.suppliers.map(x=>x.name),'the evaluation, as the server orders it');

 // 2) كشف الحساب: مجاميع الخادم والمستلمات والدفعات والطباعة، والدفعة عدد صحيح، ودون اتصال بانتظار المزامنة
 await s.press(s.btn('كشف حساب',s.sp(s1)));assert.ok(await until(()=>s.$('#sp_st')));
 let stx=s.$('#sp_st').textContent;
 assert.ok(stx.includes('كشف حساب: مورد دبي')&&s.$('#st_tot').textContent.includes(money(st,ev1.balance))&&!/أحدث الحركات فقط/.test(stx),stx);
 assert.equal(s.$('#st_rc').children.length,1);assert.ok(s.$('#st_rc').textContent.includes('40غ')&&s.$('#st_rc').textContent.includes(FM.f(ev1.payable)));
 assert.ok(s.$('#st_pay').textContent.includes('دفعة أولى')&&s.$('#st_pay').textContent.includes('1,000,000'));
 assert.ok(s.$('#sp_st').classList.contains('print-area'));await s.press(s.btn('طباعة',s.$('#sp_st')));assert.equal(s.w.__printed,1,'printed');
 s.w.__off=true;s.set('#sp_amt','1500.7');await s.press(s.btn('تسجيل'));assert.ok(await until(()=>s.$('#sp_perr')?.textContent==='المبلغ غير صالح'));
 s.set('#sp_amt','');await s.press(s.btn('تسجيل'));assert.ok(await until(()=>s.$('#sp_perr')?.textContent==='أدخل المبلغ'));assert.equal(s.stored().outbox.length,0,'nothing queued');
 s.set('#sp_amt','250000');s.set('#sp_nt',' نقداً ');await s.press(s.btn('تسجيل'));assert.ok(await until(()=>/سُجّلت الدفعة/.test(s.text())));
 let op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload.supplier_id,op.payload.amount,op.payload.note],['supplier.pay',s1,250000,'نقداً']);
 assert.ok(s.$('#st_pay').firstElementChild.textContent.includes('بانتظار المزامنة')&&s.$('#st_pay').firstElementChild.textContent.includes('250,000'),'shown at once');
 assert.ok(s.$('#st_tot').textContent.includes(money(st,ev1.balance)),'the balance stays the server\'s until it is read');
 s.online();assert.ok(await until(()=>!s.stored().outbox.length&&s.$('#st_tot')?.textContent.includes(money(st,ev1.balance-250000))&&!s.$('#st_pay').textContent.includes('بانتظار'),15000),'sent and read back');
 await s.press(s.btn('إغلاق',s.$('#sp_st')));assert.ok(await until(()=>!s.$('#sp_st')));

 // 3) مورد جديد دون اتصال ثم الخادم
 s.w.__off=true;await s.press(s.btn('+ مورد'));assert.ok(await until(()=>s.$('#sp_n')));await s.press(s.btn('حفظ'));
 assert.ok(await until(()=>s.$('#sp_err')?.textContent==='اسم المورد مطلوب'));
 s.set('#sp_n','  مورد البصرة ');s.set('#sp_p','123');await s.press(s.btn('حفظ'));assert.ok(await until(()=>s.$('#sp_err')?.textContent==='رقم الهاتف غير صالح'));
 s.set('#sp_p','0770 111 2233');s.set('#sp_o',' سبائك ');await s.press(s.btn('حفظ'));assert.ok(await until(()=>/تم حفظ المورد/.test(s.text())&&!s.$('#sp_n')));
 op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload.name,op.payload.phone,op.payload.notes],['supplier.set','مورد البصرة','9647701112233','سبائك']);const sn=op.payload.id;
 assert.ok(s.sp(sn).textContent.includes('بانتظار المزامنة')&&s.sp(sn).textContent.includes('المجاميع بعد القراءة التالية'),'shown at once, no totals yet');
 s.online();assert.ok(await until(()=>!s.stored().outbox.length&&s.sp(sn)&&!s.sp(sn).textContent.includes('بانتظار'),15000),'sent and read back');

 // 4) أمر شراء جديد: الافتراضيات، والرفض، والملخّص، ودون اتصال ثم رقمه
 s.w.__off=true;await s.press(s.btn('+ أمر شراء'));assert.ok(await until(()=>s.$('#po_s')));
 assert.deepEqual([[...s.$('#po_s').options].map(o=>o.textContent).sort(),s.$('#po_c').value,s.$('#po_fx'),s.$('#po_sh').value,s.$('#po_due').value,s.$('#pl_k0').value],[['مورد البصرة','مورد دبي'],'IQD',null,'0',ymd(Date.now()+14*day),'21'],'active suppliers only, dinars with no rate, due in 14 days, carat 21');
 s.set('#po_s',s1);s.set('#po_c','USD');assert.ok(await until(()=>s.$('#po_fx')?.value==='1310'),'the rate for another currency');
 await s.press(s.btn('إصدار الأمر'));assert.ok(await until(()=>s.$('#po_err')?.textContent==='أكمل وزن وسعر كل بند'));
 s.set('#pl_w0','10');s.set('#pl_p0','90.25');s.set('#po_sh','1500.7');await s.press(s.btn('إصدار الأمر'));assert.ok(await until(()=>s.$('#po_err')?.textContent==='الشحن/الرسوم غير صالحة'),'a fraction is refused, not rounded');
 s.set('#po_sh','30000');s.set('#po_fx','1310.5');
 const psum=()=>[...s.$('#po_sum').children].map(c=>c.lastElementChild.textContent),v=10*90.25*1310.5;
 assert.ok(await until(()=>psum()[3]===money(st,(v+30000)/10)),psum().join('|'));assert.deepEqual(psum(),['10 غ',money(st,v),money(st,30000),money(st,(v+30000)/10)]);
 await s.press(s.btn('+ بند'));assert.ok(await until(()=>s.$('#pl_w1')));assert.equal(s.d.querySelectorAll('[aria-label^="حذف البند"]').length,2,'a remove button on each line once there are two');
 await s.press(s.d.querySelector('[aria-label="حذف البند 2"]'));assert.ok(await until(()=>!s.$('#pl_w1')));
 assert.equal(s.stored().outbox.length,0,'nothing queued yet');
 await s.press(s.btn('إصدار الأمر'));assert.ok(await until(()=>/أُصدر الأمر/.test(s.text())&&!s.$('#po_s')));
 op=s.stored().outbox.at(-1);assert.deepEqual({...op.payload,id:0,due:0},{id:0,supplier_id:s1,currency:'USD',fx_rate:1310.5,lines:[{w:10,k:21,origin:org,price:90.25}],shipping:30000,fees:0,due:0});const pn=op.payload.id;
 assert.ok(s.po(pn).textContent.includes('بانتظار الترقيم')&&s.po(pn).textContent.includes('بانتظار المزامنة')&&s.btn('استلام بالوزن',s.po(pn)).disabled,'no receipt before it is sent');
 s.online();assert.ok(await until(()=>!s.stored().outbox.length&&/^P/.test(s.po(pn)?.querySelector('b').textContent||''),15000),'numbered once read');

 // 5) الاستلام تحت الأمر: الفرق بسماح الخادم، والسطر المسمّى بلا وزن مرفوض بموضعه، ثم الخادم
 s.w.__off=true;await s.press(s.btn('استلام بالوزن',s.po(p1)));assert.ok(await until(()=>s.$('#sp_rv')));
 assert.ok(s.$('#sp_rv [data-line="0"]').textContent.includes('مطلوب 100غ · مستلم سابقاً 40غ'));
 s.set('#rc_n0_0','سبيكة');s.set('#rc_w0_0','59.4996');s.set('#rc_n1_0','خاتم');s.set('#rc_w1_0','50');s.set('#rc_s1_0','0');s.click(s.$('#rc_close'));
 const rsum=()=>[...s.$('#rc_sum').children].map(c=>[c.children[0].textContent,c.children[1].textContent]);
 assert.ok(await until(()=>rsum()[0][0]==='بند 1: مطلوب 100 · مستلم 99.5'),JSON.stringify(rsum()));assert.deepEqual(rsum(),[['بند 1: مطلوب 100 · مستلم 99.5','-0.5غ (0.5%)'],['بند 2: مطلوب 50 · مستلم 50','0غ (0%)']]);
 assert.equal(s.$('#rc_conf'),null,'at the tolerance (0.5%) no confirmation is asked, as the server');
 await s.press(s.btn('+ قطعة',s.$('#sp_rv [data-line="0"]')));assert.ok(await until(()=>s.$('#rc_n0_1')));s.set('#rc_n0_1','زيادة');
 await s.press(s.btn('تأكيد الاستلام'));assert.ok(await until(()=>s.$('#rc_err')?.textContent==='وزن القطعة 2 في البند 1 غير صالح'),'a named row with no weight is refused at its place');
 assert.ok(!s.stored().outbox.some(o=>o.type==='po.receive'),'refused before the queue');s.set('#rc_n0_1','');
 await s.press(s.btn('تأكيد الاستلام'));assert.ok(await until(()=>/أُرسل الاستلام/.test(s.text())&&!s.$('#sp_rv')));
 op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload.po_id,op.payload.close,op.payload.confirm,op.payload.items.map(i=>[i.name,i.w,i.k,i.line])],['po.receive',p1,true,undefined,[['سبيكة',59.4996,21,0],['خاتم',50,18,1]]]);assert.deepEqual(op.payload.items.map(i=>i.stamped),[true,false],'stamped or not, as chosen');
 assert.ok(s.po(p1).textContent.includes('الاستلام بانتظار المزامنة')&&s.btn('استلام بالوزن',s.po(p1)).disabled);
 s.online();assert.ok(await until(()=>!s.stored().outbox.length&&s.po(p1).textContent.includes('مُستلَم')&&!s.btn('استلام بالوزن',s.po(p1)),15000),'closed in the server with no confirmation');
 assert.ok(await until(()=>s.stored().items.some(i=>i.name==='سبيكة'&&i.status==='جديد')),'the pieces are in the inventory after the sync');
 // فوق السماح: التأكيد والملاحظة
 await s.press(s.btn('استلام بالوزن',s.po(p2)));assert.ok(await until(()=>s.$('#rc_n0_0')));s.set('#rc_n0_0','سلسلة');s.set('#rc_w0_0','18');s.click(s.$('#rc_close'));
 assert.ok(await until(()=>s.$('#rc_conf')&&/فرق الوزن يتجاوز السماح \(0.5%\)/.test(s.$('#sp_rv').textContent)));
 await s.press(s.btn('تأكيد الاستلام'));assert.ok(await until(()=>s.$('#rc_err')?.textContent==='أكّد فرق الوزن وأضف ملاحظة'));
 s.click(s.$('#rc_conf'));s.set('#rc_note',' نقص من المورد ');await s.press(s.btn('تأكيد الاستلام'));assert.ok(await until(()=>/أُرسل الاستلام/.test(s.text())));
 op=s.stored().outbox.at(-1);assert.deepEqual([op.payload.confirm,op.payload.note],[true,'نقص من المورد']);
 assert.ok(await until(()=>!s.stored().outbox.length&&s.po(p2).textContent.includes('مُستلَم'),15000),'applied by the server');
 // خطأ القراءة: رسالته، ويبقى آخر ما قُرئ
 s.w.__opsFail=true;await s.press(s.btn('↻ تحديث'));assert.ok(await until(()=>/تعذّر التحميل: خطأ تجريبي/.test(s.text())&&s.po(p1)));s.w.close();

 // 6) عند حدّ القراءة: الكشف يقول إنه أحدث الحركات فقط، والمجاميع من الخادم
 const opsNow=await call('GET','/ops/overview',null,r.token),seedWith=(x,fn)=>{const o=JSON.parse(seedFor(x));fn(o);return JSON.stringify(o)};
 const capped={...opsNow,eval:{...opsNow.eval,suppliers:opsNow.eval.suppliers.map(x=>x.id===s1?{...x,balance:x.balance+7}:x)},payments:[...opsNow.payments,...Array.from({length:SP.LIMITS.payments-opsNow.payments.length},(_,i)=>({id:'pf'+i,supplier_id:s0,t:1,amount:1,note:''}))]};
 s=await screen(seedWith(r,o=>{o.readSid=A;o.ops=capped;o._t_ops=Date.now()}),'/app/suppliers',true);assert.ok(await until(()=>s.sp(s1)));
 await s.press(s.btn('كشف حساب',s.sp(s1)));assert.ok(await until(()=>s.$('#sp_st')));const ev2=opsNow.eval.suppliers.find(x=>x.id===s1);
 assert.ok(/يعرض الكشف أحدث الحركات فقط \(آخر 300 أمر شراء و500 استلام و300 دفعة في المتجر\)، والمستحق والمدفوع والرصيد من الخادم\./.test(s.$('#sp_st').textContent),'said plainly at the limit');
 assert.ok(s.$('#st_tot').textContent.includes(money(st,ev2.balance+7)),'the server\'s balance as it gives it, never one worked out (here it differs from payable − paid on purpose)');
 // a receipt form whose order is received meanwhile (another device) closes
 const openPo=opsNow.pos.find(x=>x.status!=='received');
 await s.press(s.btn('إغلاق',s.$('#sp_st')));await s.press(s.btn('استلام بالوزن',s.po(openPo.id)));assert.ok(await until(()=>s.$('#sp_rv')));
 {const x=s.stored();x.ops.pos=x.ops.pos.map(p=>p.id===openPo.id?{...p,status:'received'}:p);s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'));}
 assert.ok(await until(()=>!s.$('#sp_rv')&&s.po(openPo.id).textContent.includes('مُستلَم')),'the form closes once the order is received');
 s.w.close();
 s=await screen(seedWith(r,o=>{o.readSid=A;o.ops={...opsNow,eval:{suppliers:[],workshops:[]}};o._t_ops=Date.now()}),'/app/suppliers',true);assert.ok(await until(()=>s.sp(s1)));
 await s.press(s.btn('كشف حساب',s.sp(s1)));assert.ok(await until(()=>s.$('#sp_st')));
 assert.ok(!s.$('#st_tot')&&/لا تقييم لهذا المورد من الخادم بعد/.test(s.$('#sp_st').textContent),'no totals without the server\'s');s.w.close();

 // 7) المحاسب يرى ولا يكتب، والبائع لا شاشة له ولا قراءة، ولا كتابة قبل القراءتين
 s=await screen(seedFor(ac));assert.ok(await until(()=>s.stored().readSid===A&&s.stored()._t_ops&&s.po(p1)),'the accountant reads it');
 assert.equal(s.btn('+ مورد'),undefined);assert.equal(s.btn('+ أمر شراء'),undefined);assert.equal(s.d.querySelectorAll('li[data-po] button').length,0,'no receipt');
 await s.press(s.btn('كشف حساب',s.sp(s1)));assert.ok(await until(()=>s.$('#sp_st')));assert.ok(s.$('#st_tot')&&!s.$('#sp_amt')&&s.btn('طباعة',s.$('#sp_st')),'the statement, without the payment form');s.w.close();
 s=await screen(seedFor(se));await wait(600);assert.ok(/الموردون والمشتريات للمالك والمحاسب/.test(s.text())&&!s.po(p1));
 assert.ok(!s.w.__calls.some(u=>u.includes('/ops/overview')),'the seller does not ask for it');s.w.close();
 for(const [why,fn] of [['the suppliers read, not the store',o=>{o.ops=opsNow;o._t_ops=Date.now()}],['the store read, not the suppliers',o=>{o.readSid=A;o.items=[]}]]){
  s=await screen(seedWith(r,fn),'/app/suppliers',true);await wait(300);
  assert.equal(s.btn('+ أمر شراء'),undefined,'no writing: '+why);assert.equal(s.btn('+ مورد'),undefined,why);assert.equal(s.d.querySelectorAll('li[data-po] button').length,0,why);s.w.close();
 }
 s=await screen(seedFor(r),'/app/suppliers',true);await wait(300);
 assert.ok(/لم تُقرأ بيانات المتجر على هذا الجهاز بعد/.test(s.text())&&/لم تُحمَّل البيانات بعد/.test(s.text()));s.w.close();
 // «الموردون» في ترويسة المخزون للمالك والمحاسب، لا للبائع (M3.6.2)
 for(const [who,x,has] of [['owner',r,true],['accountant',ac,true],['seller',se,false]]){
  s=await screen(seedFor(x),'/app/inventory');assert.ok(await until(()=>s.$('h1')&&s.$('h1').textContent==='المخزون'));await wait(200);
  const a=[...s.d.querySelectorAll('main a')].find(l=>l.textContent==='الموردون');
  if(has)assert.equal(a&&a.getAttribute('href'),'/app/suppliers','the suppliers link: '+who);else assert.equal(a,undefined,'no suppliers link: '+who);
  if(who==='owner'){a.dispatchEvent(new s.w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));assert.ok(await until(()=>s.w.location.pathname==='/app/suppliers'&&s.$('h1').textContent.startsWith('الموردون')),'it opens the suppliers');}
  s.w.close();
 }


 // 8) P4-U.4: واتساب إلى المورد للمالك
 {const s3=C.uid(),p3=C.uid(),pa=C.uid(),pb=C.uid();C.enqueue(ns,'supplier.set',{id:s3,name:'مورد بلا رقم',phone:'',notes:''});
  C.enqueue(ns,'po.create',{id:p3,supplier_id:s3,currency:'IQD',lines:[{w:5,k:18,origin:org,price:100000}],shipping:0,fees:0,due:ymd(now+5*day)});
  C.enqueue(ns,'po.create',{id:pa,supplier_id:s1,currency:'IQD',lines:[{w:12.5,k:21,origin:org,price:118000},{w:3,k:18,origin:org2,price:95000}],shipping:0,fees:0,due:ymd(now-2*day)});
  C.enqueue(ns,'po.create',{id:pb,supplier_id:s1,currency:'IQD',lines:[{w:20,k:21,origin:org,price:118000}],shipping:0,fees:0,due:ymd(now+9*day)});
  const q=await C.pushAll(ns,napi);assert.equal(q.rejected.length,0,JSON.stringify(q));
  s=await screen(seedFor(r));assert.ok(await until(()=>s.stored()._t_ops&&s.po(p3)),'read');
  const opened=[];s.w.open=u=>{opened.push(u)};
  const wa=(id,t)=>s.btn(t,s.po(id)),ord='إرسال الأمر عبر واتساب',rem='تذكير المورد عبر واتساب';
  assert.ok(wa(pa,ord)&&wa(pa,rem),'the late order: both');assert.ok(wa(pb,ord)&&!wa(pb,rem),'not late: the order alone');
  for(const x of s.stored().ops.pos.filter(x=>x.status==='received'))assert.ok(!wa(x.id,ord)&&!wa(x.id,rem),'none on a received order');
  const P2=s.stored().ops.pos.find(x=>x.id===pb),stn=s.stored().st.name;
  const want=TPL_DEF.po_order.replace('{المورد}','مورد دبي').replace('{المتجر}',stn).replace('{الرقم}',P2.no).replace('{البنود}',`\n- ${g(20)} غ عيار 21 ${org}`).replace('{التاريخ}',ymd(now+9*day));
  const n0=s.stored().outbox.length;s.w.__off=true;await s.press(wa(pb,ord));
  assert.ok(await until(()=>/فُتح واتساب والرسالة جاهزة/.test(s.text())),'the note');
  let ob=s.stored().outbox.slice(n0);assert.deepEqual(ob.map(o=>o.type),['wa.queue','wa.mark']);
  assert.deepEqual({...ob[0].payload,id:0},{id:0,phone:'971501234567',text:want,kind:'po_order',ref:pb},'the template, the saved number, the order');
  assert.ok(!want.includes('118000')&&!want.includes('118,000'),'no price in the lines');
  assert.deepEqual(ob[1].payload,{id:ob[0].payload.id,status:'opened'});assert.equal(opened.at(-1),'https://wa.me/971501234567?text='+encodeURIComponent(want));
  await s.press(wa(pb,ord));assert.ok(await until(()=>/فُتحت الرسالة المجهّزة من قبل/.test(s.text())),'one live message');
  assert.equal(s.stored().outbox.length,n0+2,'nothing queued twice');assert.equal(opened.length,2);assert.equal(opened[1],opened[0]);
  await s.press(wa(pa,rem));assert.ok(await until(()=>s.stored().outbox.length===n0+4));
  const P1=s.stored().ops.pos.find(x=>x.id===pa);ob=s.stored().outbox.slice(n0+2);
  assert.deepEqual([ob[0].payload.kind,ob[0].payload.ref,ob[0].payload.text],['po_late',pa,TPL_DEF.po_late.replace('{المورد}','مورد دبي').replace('{المتجر}',stn).replace('{الرقم}',P1.no).replace('{التاريخ}',ymd(now-2*day))]);
  await s.press(wa(p3,ord));assert.ok(await until(()=>/لا رقم واتساب صالح للمورد/.test(s.text())),'the server\'s message, before the queue');assert.equal(s.stored().outbox.length,n0+4);
  s.online();assert.ok(await until(()=>!s.stored().outbox.length,15000),'sent');
  const rows=await db.prepare("SELECT kind,ref,supplier_id,workshop_id,phone,status FROM wa_queue WHERE store_id=? AND kind LIKE 'po_%' ORDER BY kind").all(A);
  assert.deepEqual(rows.map(x=>({...x})),[{kind:'po_late',ref:pa,supplier_id:s1,workshop_id:null,phone:'971501234567',status:'opened'},{kind:'po_order',ref:pb,supplier_id:s1,workshop_id:null,phone:'971501234567',status:'opened'}]);
  const seed=s.w.localStorage.getItem(C.KEY);s.w.close();
  s=await screen(seed,'/app/messages');assert.ok(await until(()=>s.d.querySelectorAll('li[data-wa]').length===2));
  const ol=[...s.d.querySelectorAll('li[data-wa]')].map(l=>l.textContent);
  assert.ok(ol.some(t=>t.includes('مورد دبي')&&t.includes('أمر شراء إلى المورد'))&&ol.some(t=>t.includes('مورد دبي')&&t.includes('تذكير المورد بأمر شراء متأخر')),'the supplier\'s name and the kind: '+ol.join(' | '));
  s.w.close();}


 srv.close();console.log('app-suppliers OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
