// M3.4.2 (خطة M3.4): الزبون والهوية وشكر واتساب في /app/sale، في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: «ربط
// بزبون» واختيار زبون محفوظ يملأ اسمه وهويته كما pcuSet، وزبوناً جديداً كما quickSave (والتحقّق قبل الطابور)، وحقلي الهوية فوق الحد
// إلزاميين مع aml_enforce (و«إتمام البيع» معطّل حتى يُكتبا) واختياريين بدونه، وأن الحمولة تحمل الزبون والهوية كما salePayload، والإيصال
// بالزبون، و«شكر عبر واتساب» للمالك (wa.queue وwa.mark ورابط wa.me) وللبائع (في قائمة المالك)، وأن الشكر لا يظهر لبيع بلا زبون.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),S=require('../web/src/app/sale.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الزبائن',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name,id={big:C.uid(),big2:C.uid(),big3:C.uid(),small:C.uid(),small2:C.uid(),tiny:C.uid()},cu=C.uid();
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});C.enqueue(ns,'settings.set',{aml_usd:4000,usd_rate:1310,aml_enforce:true});
 C.enqueue(ns,'customer.set',{id:cu,name:'سارة محمود',phone:'07701112233',id_no:'ID-778'});const gone=C.uid();C.enqueue(ns,'customer.set',{id:gone,name:'زبون معطّل',phone:''});C.enqueue(ns,'customer.set',{id:gone,name:'زبون معطّل',phone:'',active:false});
 for(const [k,name,w] of [['big','طقم ثقيل',50],['big2','طقم ثانٍ',50],['big3','طقم ثالث',50],['small','خاتم',4],['small2','حلق',5],['tiny','دبلة',2]])C.enqueue(ns,'item.add',{item:{id:id[k],name,w,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 assert.equal((await C.pushAll(ns,napi)).applied,11);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed)=>{
  const html=(await (await fetch(base+'/app/sale')).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+'/app/sale',runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=false;w.open=(u)=>{w.__opened=u};w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=t=>[...d.querySelectorAll('main button')].find(b=>b.textContent.trim()===t||b.textContent.replace(/\s+/g,'')===t.replace(/\s+/g,''));
  const add=async x=>{assert.ok(await until(()=>$(`li[data-id="${x}"] button`)),'offered');await press($(`li[data-id="${x}"] button`));assert.ok(await until(()=>$(`[data-line="${x}"]`)))};
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,set,click,press,btn,add,stored,box:()=>$('#sl_ok'),done:()=>btn('إتمام البيع'),text:()=>$('main').textContent}};

 // 1) «ربط بزبون»: زبون محفوظ يملأ اسمه وهويته، وفوق الحد مع القاعدة: الحقلان إلزاميان
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid&&s.stored().cu.length===2));await s.add(id.big);
 assert.ok(/العملية فوق الحد القانوني \(4,000\$\): اسم الزبون ورقم هويته إلزاميان/.test(s.text()),'mandatory above the limit');
 s.click(s.box());await wait(100);assert.ok(s.done().disabled&&/اسم الزبون ورقم هويته إلزاميان/.test(s.$('#sl_why').textContent),'blocked without the identity');
 assert.equal(s.$('#sl_cu'),null,'the customer picker is folded');await s.press(s.btn('ربط بزبون (اختياري)+'));assert.ok(await until(()=>s.$('#sl_cu')));
 assert.ok(![...s.$('#sl_cu').options].some(o=>o.value===gone),'an inactive customer is not offered');s.set('#sl_cu',cu);assert.ok(await until(()=>s.$('#sl_cn').value==='سارة محمود'&&s.$('#sl_ci').value==='ID-778'),'the saved name and identity, as pcuSet');
 assert.equal(s.box().checked,true,'choosing a customer keeps the confirmation');assert.ok(await until(()=>!s.done().disabled));
 const want=S.salePayload(s.stored(),{...S.emptyCart(),ids:[id.big],ok:true,cu,cn:'سارة محمود',ci:'ID-778'});
 assert.deepEqual([want.customer,want.cust_id],[{name:'سارة محمود',id_no:'ID-778'},cu]);
 s.w.__off=true;await s.press(s.done());assert.ok(await until(()=>/فاتورة بيع/.test(s.text())));const op=s.stored().outbox.at(-1);
 assert.equal(s.$('#rc_br'),null,'one branch: no branch line');
 assert.deepEqual([op.type,op.payload],['sale',{...want,verify_token:op.payload.verify_token,quote:op.payload.quote}]);{const q=op.payload.quote,inv=s.stored().invL.find(v=>v.op_id===op.op_id);assert.ok(q&&inv&&q.total===inv.total&&inv.lines.every(l=>q.lines[l.item.id].gp===l.gp&&q.lines[l.item.id].stamp===l.stamp),'H2: the receipt\'s figures ride with the sale');}assert.match(op.payload.verify_token,/^[0-9a-f]{32}$/);assert.ok(/الزبون: سارة محمود/.test(s.text())&&/الهوية: ID-778/.test(s.text()),'the customer on the receipt');
 // 2) الشكر للمالك: wa.queue ثم wa.mark ورابط wa.me
 const q0=s.stored().outbox.length;await s.press(s.btn('شكر عبر واتساب'));assert.ok(await until(()=>s.stored().outbox.length===q0+2));
 const [wq,wm]=s.stored().outbox.slice(-2);assert.deepEqual([wq.type,wq.payload.cust_id,wq.payload.phone,wq.payload.kind,wm.type,wm.payload],['wa.queue',cu,'9647701112233','thanks','wa.mark',{id:wq.payload.id,status:'opened'}]);
 assert.ok(/فاتورتكم \(قيد الترقيم\)/.test(wq.payload.text),'no number yet: «(قيد الترقيم)»: '+wq.payload.text);assert.equal(wq.payload.ref,'inv:'+op.op_id);
 assert.equal(s.w.__opened,'https://wa.me/9647701112233?text='+encodeURIComponent(wq.payload.text),'WhatsApp opened');assert.ok(/فُتح واتساب والرسالة جاهزة/.test(s.text()));
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'all sent');
 const inv=(await call('GET','/invoices',null,r.token)).rows.find(v=>v.cust_id===cu);assert.deepEqual([inv.customer,inv.cust_id],[{name:'سارة محمود',id_no:'ID-778'},cu],'on the server');
 // بعد الترقيم: الشكر بالرقم
 assert.ok(await until(()=>/رقم S/.test(s.text())));const no=s.stored().invS.find(v=>v.cust_id===cu).no;assert.ok(s.text().includes('رقم '+no));s.w.__off=true;await s.press(s.btn('شكر عبر واتساب'));assert.ok(await until(()=>s.stored().outbox.some(o=>o.type==='wa.queue'&&o.payload.text.includes('فاتورتكم '+no)&&o.payload.ref==='inv:'+no)),'the number once known: '+JSON.stringify(s.stored().outbox.map(o=>o.payload)));s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0));
 // 3) زبون جديد: التحقّق قبل الطابور ثم الاختيار
 await s.press(s.btn('بيع جديد'));await s.add(id.big2);await s.press(s.btn('ربط بزبون (اختياري)+'));assert.ok(await until(()=>s.$('#sl_cu')));
 await s.press(s.btn('+ جديد'));assert.ok(await until(()=>s.$('#sl_qn')));const q1=s.stored().outbox.length;
 await s.press(s.btn('حفظ واختيار'));assert.ok(await until(()=>/الاسم مطلوب/.test(s.text())));s.set('#sl_qn','أم حسين');s.set('#sl_qp','123');await s.press(s.btn('حفظ واختيار'));
 assert.ok(await until(()=>/رقم واتساب غير صالح/.test(s.text())));assert.equal(s.stored().outbox.length,q1,'nothing queued');
 s.w.__off=true;s.set('#sl_qp','0790 555 4433');await s.press(s.btn('حفظ واختيار'));assert.ok(await until(()=>s.$('#sl_qn')===null),'saved and closed');
 const co=s.stored().outbox.at(-1);assert.deepEqual([co.type,co.payload.name,co.payload.phone],['customer.set','أم حسين','9647905554433']);
 assert.equal(s.$('#sl_cu').value,co.payload.id,'chosen');
 {const x=s.stored();x.cu=x.cu.filter(c=>c.id!==co.payload.id);s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))}
 assert.ok(await until(()=>s.$('#sl_cu').value===co.payload.id&&s.$('#sl_cu').selectedOptions[0].textContent==='أم حسين'),'still chosen while a read leaves it out');assert.equal(s.$('#sl_cn').value,'أم حسين','its name in the identity field');assert.equal(s.$('#sl_ci').value,'');
 s.set('#sl_ci',' Z-1 ');s.click(s.box());assert.ok(await until(()=>!s.done().disabled));await s.press(s.done());assert.ok(await until(()=>/فاتورة بيع/.test(s.text())));
 const op2=s.stored().outbox.at(-1);assert.deepEqual([op2.payload.customer,op2.payload.cust_id],[{name:'أم حسين',id_no:'Z-1'},co.payload.id]);
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0));
 // 4) القاعدة معطّلة: الحقلان اختياريان، والبيع بدونهما يُوسم في الخادم
 C.enqueue(ns,'settings.set',{aml_enforce:false});await C.pushAll(ns,napi);s.w.close();
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid&&!s.stored().st.aml_enforce));await s.add(id.big3);
 assert.ok(/اسم الزبون ورقم هويته اختياريان، وتُوسم الفاتورة للمراجعة إن بقيا فارغين/.test(s.text()),'optional');assert.ok(!/الزبون \*|اسم الزبون \*/.test(s.text()));
 // INV.6 (قرار المالك 2026-12-29: تنبيه وتأكيد ولا منع): بلا هوية يظهر التنبيه وخانة التأكيد، ولا إتمام قبلها
 assert.ok(s.$('#sl_aml')&&/المبلغ يبلغ حد الإبلاغ \([\d,]+ د\.ع\) ولم تُكتب هوية الزبون\. يمكنك إتمام العملية، وتُسجَّل في سجل التدقيق تحت مسؤولية المحل\./.test(s.$('#sl_aml').textContent),'the warning');
 assert.ok(/أفهم ذلك وأريد الإتمام/.test(s.$('#sl_aml').textContent));
 s.click(s.box());await wait(80);assert.ok(s.done().disabled&&s.$('#sl_why').textContent==='أكّد إتمام العملية فوق حد الإبلاغ بلا هوية أولاً','not before the confirmation');
 s.set('#sl_cn','سعد');await wait(60);assert.ok(s.$('#sl_aml'),'a name alone is not an ID: still warned');s.set('#sl_cn','');
 s.click(s.$('#sl_aw'));assert.ok(await until(()=>!s.done().disabled),'sells without them, once confirmed');
 await s.add(id.tiny);assert.ok(await until(()=>s.$('#sl_aw')&&!s.$('#sl_aw').checked),'other pieces: asked again');s.click(s.$('#sl_aw'));s.click(s.box());assert.ok(await until(()=>!s.done().disabled));s.w.__off=true;await s.press(s.done());assert.ok(await until(()=>/فاتورة بيع/.test(s.text())));
 const op3=s.stored().outbox.at(-1)||{payload:{}};assert.equal(op3.payload.customer,undefined);assert.equal(s.btn('شكر عبر واتساب'),undefined,'no thanks without a customer');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0));
 assert.ok(await until(async()=>(await call('GET','/audit?type='+encodeURIComponent('تنبيه امتثال'),null,r.token)).rows.length>0),'flagged by the server');
 // تحت الحد: لا حقول
 await s.press(s.btn('بيع جديد'));await s.add(id.small);assert.equal(s.$('#sl_cn'),null,'no identity fields under the limit');s.w.close();
 // 5) البائع: الرسالة في قائمة المالك
 s=await screen(seedFor(sl));assert.ok(await until(()=>s.stored().readSid));await s.add(id.small2);await s.press(s.btn('ربط بزبون (اختياري)+'));s.set('#sl_cu',cu);
 s.click(s.box());assert.ok(await until(()=>!s.done().disabled));s.w.__off=true;await s.press(s.done());assert.ok(await until(()=>/فاتورة بيع/.test(s.text())));
 const q2=s.stored().outbox.length;await s.press(s.btn('شكر عبر واتساب'));assert.ok(await until(()=>s.stored().outbox.length===q2+1));
 assert.equal(s.stored().outbox.at(-1).type,'wa.queue');assert.equal(s.w.__opened,undefined,'the seller does not open WhatsApp');assert.ok(/جُهّزت الرسالة في قائمة المدير/.test(s.text()));
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0));s.w.close();
 srv.close();console.log('app-sale-customer OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
