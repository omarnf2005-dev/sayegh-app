// M3.8.3 (خطة M3.8): المدفوعات في لوحة مالك المنصة الجديدة، في jsdom على الخادم الحقيقي بمتاجر وطلبات وإيصالات حقيقية (كـ e2e/smoke8.js).
// يثبت: طلبات الدفع (بانتظار المراجعة أولاً، والحالة بعددها، والبحث، والأعمدة والأعلام، و«الكل»)، والمراجعة: المطلوب والمُدّعى بلون المخالفة،
// والأعلام، والإيصال المرفق صورةً ورابط PDF من الخادم بالرمز، وروابط blob تُلغى عند الانتقال والإغلاق، والرفض بسبب إلزامي قبل الطلب ثم حدّ
// الخادم، و«قبول وتفعيل» بتأكيد، و«التالي» واحداً واحداً حتى لا يبقى غيره، وEscape؛ والاسترداد: الأعلام، والمبلغ الكسري قبل الطلب وحدّ الخادم،
// والاعتماد بأثره على الاشتراك، والرفض بسبب إلزامي؛ وطرق الاستلام: آخر 4 أرقام وحدها، والإضافة والتعديل للمالك، ولا يبقى الرقم في الصفحة؛
// والأدوار (المالية بلا تعديل الطرق، والدعم بلا القسم ولا طلب)، وروابط طوابير الرئيسية. ومراقب CSP لا يلتقط شيئاً في أي حالة.
const http=require('http'),crypto=require('crypto'),fs=require('fs'),os=require('os'),path=require('path'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),A=require('../admin'),B=require('../billing');
const {cspWatch}=require('./csp-watch.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),up=fs.mkdtempSync(path.join(os.tmpdir(),'dh-e2e-pay-')),srv=http.createServer(createApp(db,{webDir:DIST,uploadDir:up}));await new Promise(r=>srv.listen(0,r));const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const owner=await A.createAdmin(db,{name:'owner1',password:'admin-pass-123',role:'owner'}),fin=await A.createAdmin(db,{name:'fin1',password:'admin-pass-123',role:'finance'}),sup=await A.createAdmin(db,{name:'sup1',password:'admin-pass-123',role:'support'});
 const sessionOf=async(name,a)=>{const r=await call('POST','/admin/api/login',{name,password:'admin-pass-123',code:totp(a.totp_secret)});return {token:r.token,admin:r.admin}};
 const so=await sessionOf('owner1',owner),sf=await sessionOf('fin1',fin),ss=await sessionOf('sup1',sup);
 const meth=(await call('POST','/admin/api/payment-methods',{kind:'visa',label:'بطاقة فيزا',account_ref:'4111 1111 1111 4242',account_holder:'صاحب المنصة',instructions:'حوّل ثم أرسل الإيصال'},so.token)).method;
 let payWith=meth.id;
 const PNG=()=>Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),crypto.randomBytes(300)]),PDF=()=>Buffer.concat([Buffer.from('%PDF-1.4\n'),crypto.randomBytes(300)]);
 const mkStore=async(n)=>{const r=await call('POST','/auth/register',{store_name:n,name:'مالك',password:'password-1',password_confirm:'password-1',accept_legal:true});const l=await call('POST','/auth/login',{store_id:r.store_id,name:'مالك',password:'password-1'});return {id:r.store_id,token:l.token}};
 const pay=async(st,plan,amount,reference,file=PNG())=>{const o=(await call('POST','/payments/orders',{plan_id:(await B.getPlanByCode(db,plan)).id,period:'month'},st.token)).order;const s=await call('POST','/payments/orders/submit',{order_id:o.id,method_id:payWith,reference_no:reference,paid_at:Date.now(),amount:amount??o.amount_iqd,proof:{name:'r',data:file.toString('base64')},ack_refund_policy:true},st.token);assert.equal(s.order&&s.order.status,'submitted',JSON.stringify(s)+JSON.stringify(o));return o};
 const s1=await mkStore('محل الأول'),s2=await mkStore('محل الثاني'),s3=await mkStore('محل الثالث');
 const o1=await pay(s1,'pro',null,'REF-AAA1');await wait(5);const o2=await pay(s2,'basic',20000,'REF-BBB2');await wait(5);const o3=await pay(s3,'pro',null,'REF-CCC3',PDF());
 const st=id=>db.prepare('SELECT status,receipt_no FROM payment_orders WHERE id=?').get(id);

 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),v=[],blobs=[],revoked=[],reqs=[],confirms=[];vc.on('jsdomError',e=>{if(!/navigation/i.test(e.message))console.error(e)});
  let watch;
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.fetch=(u,o)=>{reqs.push(((o&&o.method)||'GET')+' '+u);return fetch(new URL(u,base+'/'),o)};w.confirm=m=>{confirms.push(m);return w.__confirm!==false};
   w.URL.createObjectURL=b=>{blobs.push(b);return 'blob:'+base+'/x'+blobs.length};w.URL.revokeObjectURL=u=>{revoked.push(u)};
   w.sessionStorage.setItem('adm_token',seed.token);w.sessionStorage.setItem('adm_admin',JSON.stringify(seed.admin));
   watch=cspWatch(w,base,v)}});
  const w=dom.window,d=w.document,$=s=>d.querySelector(s),text=()=>d.body.textContent;
  const type=(s,val)=>{const el=$(s);const proto=el.tagName==='TEXTAREA'?w.HTMLTextAreaElement.prototype:el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,val);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>{assert.ok(el,'no element to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const csp=label=>{watch.scan();assert.deepEqual(v,[],'CSP ('+label+'): '+v.join(' | '))};
  const rows=label=>[...d.querySelectorAll('section[aria-label="'+label+'"] tbody tr')].map(r=>[...r.cells].map(c=>c.textContent));
  const dlg=()=>$('[role=dialog]');
  const msg=()=>{const a=dlg()&&dlg().querySelector('[role=alert],[role=status]');return a&&a.textContent};
  const openRow=(label,name)=>click([...d.querySelectorAll('section[aria-label="'+label+'"] tbody button')].find(b=>b.textContent===name));
  return {w,d,$,text,type,click,btn,csp,rows,dlg,msg,openRow,blobs,revoked,reqs,confirms}};

 // 1) الطلبات للمالك: بانتظار المراجعة أولاً بعددها، والأعمدة والأعلام
 let s=await screen('/app/admin/payments',so);
 assert.ok(await until(()=>s.rows('طلبات الدفع').length===3),'three submitted orders');
 assert.equal(s.$('main h1').textContent,'المدفوعات');
 assert.deepEqual([...s.d.querySelectorAll('nav[aria-label="أقسام المدفوعات"] button')].map(b=>b.textContent+':'+b.getAttribute('aria-pressed')),['طلبات الدفع:true','الاسترداد:false','طرق الاستلام:false']);
 assert.equal(s.$('#pst').value,'submitted');assert.ok([...s.$('#pst').options].some(x=>x.textContent==='بانتظار المراجعة (3)'),'the count beside the status');
 assert.deepEqual([...s.d.querySelectorAll('section[aria-label="طلبات الدفع"] thead th')].map(t=>t.textContent),['التاريخ','المحل','الطلب','المبلغ','المُدّعى','الطريقة / المرجع','أعلام','الحالة']);
 const R=s.rows('طلبات الدفع');assert.deepEqual(R.map(r=>r[1]),['محل الثالث','محل الثاني','محل الأول'],'newest first');
 assert.equal(R[1][2],'اشتراك · الأساسية · شهري');assert.equal(R[1][4],'20,000');assert.ok(R[1][5].includes('REF-BBB2'));assert.equal(R[1][6],'مبلغ مخالف');assert.equal(R[1][7],'بانتظار المراجعة');
 assert.equal(R[2][6],'','no flags on an exact payment');
 s.csp('orders');
 // البحث برقم العملية، ثم «الكل»
 s.type('#pq','ref-bbb2');s.click(s.btn('بحث'));assert.ok(await until(()=>s.rows('طلبات الدفع').length===1&&s.rows('طلبات الدفع')[0][1]==='محل الثاني'),'search by reference');
 s.type('#pq','');s.click(s.btn('بحث'));assert.ok(await until(()=>s.rows('طلبات الدفع').length===3));

 // 2) المراجعة واحداً واحداً: الثاني (مبلغ مخالف)، الرفض بسبب إلزامي
 s.openRow('طلبات الدفع','محل الثاني');
 assert.ok(await until(()=>s.dlg()&&s.$('#pp_t').textContent==='اشتراك — محل الثاني'&&s.dlg().querySelector('img')),'review with the proof image');
 const D=()=>s.dlg().textContent;
 assert.ok(D().includes('أعلام المراجعة: مبلغ مخالف')&&D().includes('REF-BBB2')&&D().includes('25,000')&&D().includes('20,000'),'expected vs claimed');
 assert.ok([...s.dlg().querySelectorAll('b')].find(b=>b.textContent==='20,000').className.includes('text-bad'),'the claimed amount is marked');
 assert.equal(s.dlg().querySelector('img').getAttribute('src'),'blob:'+base+'/x1');assert.equal(s.blobs[0].type,'image/png','the proof from the server');
 assert.ok(D().includes('حالة المحل الآن')&&D().includes('تجربة'));
 let n=s.reqs.length;s.click(s.btn('رفض مع سبب'));assert.ok(await until(()=>s.msg()==='سبب الرفض إلزامي، ويظهر للمحل'));assert.equal(s.reqs.length,n,'no request without a reason');
 s.type('#prej','لا');s.click(s.btn('رفض مع سبب'));assert.ok(await until(()=>s.msg()==='سبب الرفض إلزامي (3 أحرف على الأقل) ويظهر للمحل'),'the server limit');assert.equal(st(o2.id).status,'submitted');
 s.type('#prej','المبلغ ناقص');s.click(s.btn('رفض مع سبب'));assert.ok(await until(()=>s.msg()==='تم الرفض'));assert.equal(st(o2.id).status,'rejected');
 assert.ok(await until(()=>!s.btn('رفض مع سبب')&&D().includes('مرفوض')&&D().includes('السبب: المبلغ ناقص')),'no decision after the decision');
 assert.ok(await until(()=>s.rows('طلبات الدفع').length===2),'the list read again');
 s.csp('review');
 // «التالي» إلى الأول (بعده في القائمة)، والرابط السابق يُلغى
 s.click(s.btn('التالي',s.dlg()));assert.ok(await until(()=>s.$('#pp_t').textContent==='اشتراك — محل الأول'&&s.dlg().querySelector('img')),'next: the first store');
 assert.ok(s.revoked.includes('blob:'+base+'/x1'),'the previous proof link revoked');
 // القبول بتأكيد
 s.w.__confirm=false;n=s.reqs.length;s.click(s.btn('قبول وتفعيل'));await wait(150);assert.equal(s.confirms.at(-1),'اعتماد الدفعة وتفعيل/تجديد الاشتراك فوراً؟');assert.equal(s.reqs.length,n,'cancelled: no request');assert.equal(st(o1.id).status,'submitted');
 s.w.__confirm=true;s.type('#pnote','تمت المطابقة');s.click(s.btn('قبول وتفعيل'));
 assert.ok(await until(()=>/^تم الاعتماد — الإيصال \S+$/.test(s.msg()||'')),'approved with the receipt number');
 const rc=st(o1.id);assert.equal(rc.status,'approved');assert.ok(s.msg().endsWith(rc.receipt_no));assert.equal((await B.entitlement(db,s1.id)).status,'active');
 assert.ok(await until(()=>D().includes('الإيصال: '+rc.receipt_no)&&D().includes('معتمد')),'the receipt in the details');
 // «التالي» إلى الثالث (PDF)، ثم لا غيره
 s.click(s.btn('التالي',s.dlg()));assert.ok(await until(()=>s.$('#pp_t').textContent==='اشتراك — محل الثالث'&&[...s.dlg().querySelectorAll('a')].find(a=>a.textContent==='فتح ملف PDF')),'next: the PDF proof');
 const pdf=[...s.dlg().querySelectorAll('a')].find(a=>a.textContent==='فتح ملف PDF');assert.ok(pdf.getAttribute('href').startsWith('blob:'));assert.equal(pdf.getAttribute('rel'),'noopener');assert.equal(s.blobs.at(-1).type,'application/pdf');
 assert.ok(await until(()=>s.btn('لا غيره بانتظار المراجعة')&&s.btn('لا غيره بانتظار المراجعة').disabled),'nothing else waits');
 s.csp('pdf');
 const last=pdf.getAttribute('href');s.d.dispatchEvent(new s.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 assert.ok(await until(()=>!s.dlg()),'Escape closes');assert.ok(s.revoked.includes(last),'closing revokes the link');
 // رابط PDF يُبنى دائماً بنوع application/pdf، لا بنوع رد الخادم كما هو (طلب المنسّق على #278)
 await db.prepare("UPDATE payment_submissions SET proof_mime='application/pdf; charset=binary' WHERE order_id=?").run(o3.id);
 s.openRow('طلبات الدفع','محل الثالث');assert.ok(await until(()=>s.dlg()&&[...s.dlg().querySelectorAll('a')].find(a=>a.textContent==='فتح ملف PDF')),'the PDF link');
 assert.equal(s.blobs.at(-1).type,'application/pdf','built as application/pdf');s.click(s.btn('إغلاق'));assert.ok(await until(()=>!s.dlg()));
 // إيصال بنوع آخر من الخادم (HTML): لا صورة ولا رابط (طلب المنسّق على #278)
 await db.prepare("UPDATE payment_submissions SET proof_mime='text/html' WHERE order_id=?").run(o3.id);
 const nb=s.blobs.length;s.openRow('طلبات الدفع','محل الثالث');
 assert.ok(await until(()=>s.dlg()&&s.$('#pp_t').textContent==='اشتراك — محل الثالث'&&s.dlg().textContent.includes('نوع ملف غير مدعوم')),'an unsupported type');
 assert.ok(!s.dlg().querySelector('img')&&!s.dlg().querySelector('a'),'no image and no link');assert.equal(s.blobs.length,nb,'no blob link made');
 s.csp('unsupported proof');s.click(s.btn('إغلاق'));assert.ok(await until(()=>!s.dlg()));
 // «الكل» بحالاتها
 s.type('#pst','all');assert.ok(await until(()=>s.rows('طلبات الدفع').length===3));assert.deepEqual(s.rows('طلبات الدفع').map(r=>r[7]).sort(),['بانتظار المراجعة','معتمد','مرفوض'].sort());
 assert.ok([...s.$('#pst').options].some(x=>x.textContent==='معتمد (1)'));
 // ?status= تبدأ به التصفية، وغير المعروفة إلى ما ينتظر المراجعة
 s=await screen('/app/admin/payments?status=approved',so);assert.ok(await until(()=>s.rows('طلبات الدفع').length===1&&s.rows('طلبات الدفع')[0][1]==='محل الأول'),'?status=approved');assert.equal(s.$('#pst').value,'approved');
 s=await screen('/app/admin/payments?status=x',so);assert.ok(await until(()=>s.rows('طلبات الدفع').length===1&&s.rows('طلبات الدفع')[0][1]==='محل الثالث'),'?status=x: what waits');assert.equal(s.$('#pst').value,'submitted');

 // 3) الاسترداد: دفعة ثانية للمحل الأول نفسها خلال 7 أيام، ثم طلبان
 const o4=await pay(s1,'pro',null,'REF-DDD4');await call('POST','/admin/api/payments/'+o4.id+'/approve',{},so.token);
 const rf1=(await call('POST','/refunds',{order_id:o1.id,reason:'duplicate',details:'دفعت مرتين بالخطأ لنفس الشهر'},s1.token)).refund,rf2=(await call('POST','/refunds',{order_id:o4.id,reason:'wrong_amount',details:'المبلغ أكثر من المطلوب'},s1.token)).refund;
 assert.equal(rf1.status,'new');
 s=await screen('/app/admin/payments?tab=refunds',so);
 assert.ok(await until(()=>s.rows('طلبات الاسترداد').length===2),'two refunds');
 assert.equal([...s.d.querySelectorAll('nav[aria-label="أقسام المدفوعات"] button')][1].getAttribute('aria-pressed'),'true','?tab=refunds');
 assert.deepEqual([...s.d.querySelectorAll('section[aria-label="طلبات الاسترداد"] thead th')].map(t=>t.textContent),['التاريخ','المحل','السبب','الدفعة','الحالة','المُسترد']);
 const rr=s.rows('طلبات الاسترداد').find(r=>r[2]==='تكرار الدفع');const amt=o1.amount_iqd,fmt=amt.toLocaleString('en-US');assert.ok(rr[3].includes(fmt)&&rr[3].includes(rc.receipt_no),rr[3]);assert.equal(rr[4],'جديد');assert.equal(rr[5],'—');
 s.csp('refunds');
 s.click([...s.d.querySelectorAll('section[aria-label="طلبات الاسترداد"] tbody tr')].find(r=>r.cells[2].textContent==='تكرار الدفع').querySelector('button'));
 assert.ok(await until(()=>s.dlg()&&s.$('#rp_t').textContent==='طلب استرداد — محل الأول'&&s.$('#ra')&&s.$('#ra').value===String(amt)),'the amount defaults to the payment');
 assert.ok(s.dlg().textContent.includes('دفعت مرتين بالخطأ لنفس الشهر')&&s.dlg().textContent.includes('دفعة مطابقة لنفس الباقة والمدة خلال 7 أيام (1)'),'details and flag');
 n=s.reqs.length;s.type('#ra','1.5');s.click(s.btn('اعتماد الاسترداد'));assert.ok(await until(()=>s.msg()==='مبلغ الاسترداد عدد صحيح بالدينار'));assert.equal(s.reqs.length,n,'a fraction: no request');
 s.type('#ra','99999999');s.type('#rm','زين كاش');s.type('#rr','RF-9');s.click(s.btn('اعتماد الاسترداد'));assert.ok(await until(()=>s.msg()==='مبلغ الاسترداد عدد صحيح من 1 إلى '+amt),'the server cap');
 s.type('#ra','5000');s.type('#rn','تكرار مؤكد');s.click(s.btn('اعتماد الاسترداد'));assert.ok(await until(()=>s.msg()==='اعتُمد الاسترداد'));
 const r1=db.prepare('SELECT status,refund_amount,subscription_action FROM refund_requests WHERE id=?').get(rf1.id);assert.deepEqual({...r1},{status:'approved',refund_amount:5000,subscription_action:'stop_renewal'});
 assert.equal((await B.entitlement(db,s1.id)).status,'cancelled_pending','stop renewal applied');
 assert.ok(await until(()=>s.dlg().textContent.includes('القرار: معتمد — 5,000 عبر زين كاش (RF-9)')&&!s.$('#ra')),'the decision line');
 assert.ok(await until(()=>s.rows('طلبات الاسترداد').some(r=>r[4]==='معتمد'&&r[5]==='5,000')),'the list read again');
 s.click(s.btn('إغلاق'));assert.ok(await until(()=>!s.dlg()));
 s.click([...s.d.querySelectorAll('section[aria-label="طلبات الاسترداد"] tbody tr')].find(r=>r.cells[2].textContent==='خطأ في المبلغ').querySelector('button'));
 assert.ok(await until(()=>s.$('#rp_t')&&s.$('#ra')));
 n=s.reqs.length;s.click(s.btn('رفض'));assert.ok(await until(()=>s.msg()==='سبب الرفض إلزامي'));assert.equal(s.reqs.length,n,'no reason: no request');
 s.type('#rn','لا');s.click(s.btn('رفض'));assert.ok(await until(()=>s.msg()==='سبب الرفض إلزامي (3 أحرف على الأقل)'));
 s.type('#rn','المبلغ صحيح');s.click(s.btn('رفض'));assert.ok(await until(()=>s.msg()==='رُفض الطلب'));assert.equal(db.prepare('SELECT status FROM refund_requests WHERE id=?').get(rf2.id).status,'rejected');
 assert.ok(await until(()=>s.dlg().textContent.includes('القرار: مرفوض · المبلغ صحيح · owner1')));
 s.csp('refund decided');

 // 4) طرق الاستلام للمالك: آخر 4 أرقام، والإضافة والتعديل
 s=await screen('/app/admin/payments?tab=methods',so);
 assert.ok(await until(()=>s.rows('طرق الاستلام').length===1),'one method');
 assert.deepEqual(s.rows('طرق الاستلام')[0],['بطاقة فيزا','فيزا','•••• 4242','صاحب المنصة','فعّالة']);
 assert.ok(s.text().includes('لا تُدخل أي رقم سري (PIN) ولا رمز CVV في أي حقل.'));assert.ok(!s.text().includes('4111'),'never the full number');
 s.click(s.btn('+ طريقة استلام'));assert.ok(await until(()=>s.$('#mf_t')&&s.$('#mf_t').textContent==='طريقة استلام جديدة'));
 assert.deepEqual([...s.$('#mk').options].map(o=>o.textContent),['زين كاش','فيزا','ماستر كارد','تحويل مصرفي','أخرى']);assert.equal(s.$('#ma').getAttribute('autocomplete'),'off');
 n=s.reqs.length;s.type('#ms','1.5');s.click(s.btn('حفظ'));assert.ok(await until(()=>s.msg()==='الترتيب عدد صحيح'));assert.equal(s.reqs.length,n);
 s.type('#ms','2');s.type('#ml','ز');s.click(s.btn('حفظ'));assert.ok(await until(()=>s.msg()==='اسم الطريقة من 2 إلى 60 حرفاً'));
 s.type('#mk','zaincash');s.type('#ml','زين كاش المحل');s.type('#ma','0770 123 4567');s.type('#mh','المنصة');s.type('#mi','حوّل إلى المحفظة');s.click(s.btn('حفظ'));
 assert.ok(await until(()=>s.msg()==='تم الحفظ'),'saved');assert.equal(s.$('#ma').value,'','the typed number is cleared');assert.ok(s.dlg().textContent.includes('(الحالي: •••• 4567'));assert.equal(s.$('#mf_t').textContent,'تعديل طريقة استلام');
 const zm=db.prepare("SELECT * FROM payment_methods WHERE label='زين كاش المحل'").get();assert.equal(zm.kind,'zaincash');assert.equal(zm.sort,2);assert.ok(!zm.account_ref.includes('4567'),'encrypted at rest');
 assert.ok(await until(()=>s.rows('طرق الاستلام').length===2));assert.ok(!s.text().includes('0770 123'),'the number is gone from the page');
 s.click(s.btn('إغلاق'));assert.ok(await until(()=>!s.dlg()));
 s.openRow('طرق الاستلام','بطاقة فيزا');assert.ok(await until(()=>s.$('#mf_t')&&s.$('#ml').value==='بطاقة فيزا'&&s.$('#ma').value===''),'edit: the number is never read');
 assert.ok(s.dlg().textContent.includes('(الحالي: •••• 4242 — اتركه فارغاً للإبقاء)'));
 s.click(s.$('#mc'));s.click(s.btn('حفظ'));assert.ok(await until(()=>s.msg()==='تم الحفظ'));
 assert.ok(await until(()=>s.rows('طرق الاستلام').some(r=>r[0]==='بطاقة فيزا'&&r[4]==='معطّلة')),'deactivated');
 const vm=db.prepare('SELECT account_ref,active FROM payment_methods WHERE id=?').get(meth.id);assert.equal(vm.active,0);assert.ok((await call('GET','/admin/api/payment-methods',null,so.token)).methods.find(m=>m.id===meth.id).account_hint==='•••• 4242','the account kept');
 s.csp('methods');

 // 5) الأدوار: المالية ترى الطرق بلا تعديل، والدعم بلا القسم ولا طلب
 s=await screen('/app/admin/payments?tab=methods',sf);
 assert.ok(await until(()=>s.rows('طرق الاستلام').length===2));assert.ok(!s.btn('+ طريقة استلام'),'finance: no add');assert.equal(s.d.querySelectorAll('section[aria-label="طرق الاستلام"] tbody button').length,0,'finance: no edit');
 s=await screen('/app/admin/payments',sf);assert.ok(await until(()=>s.rows('طلبات الدفع').length===1&&s.rows('طلبات الدفع')[0][1]==='محل الثالث'),'finance: the orders');s.csp('finance');
 s=await screen('/app/admin/payments',ss);
 assert.ok(await until(()=>s.text().includes('هذا القسم ليس لدورك.')),'support: not yours');await wait(150);assert.ok(!s.reqs.some(r=>r.includes('/admin/api/payments')||r.includes('/admin/api/refunds')),'support: no request');

 // 6) طوابير الرئيسية إلى المدفوعات
 payWith=zm.id;await pay(s2,'basic',null,'REF-EEE5'); // الفيزا معطّلة الآن، فبطريقة زين كاش المفعّلة
 s=await screen('/app/admin',so);
 assert.ok(await until(()=>s.btn('مراجعة')));s.click(s.btn('مراجعة'));
 assert.ok(await until(()=>s.w.location.pathname==='/app/admin/payments'&&s.rows('طلبات الدفع').map(r=>r[1]).join()==='محل الثاني,محل الثالث'),'the payments queue opens the orders');
 s=await screen('/app/admin',so);assert.ok(await until(()=>s.btn('فتح')));s.click(s.btn('فتح'));
 assert.ok(await until(()=>s.w.location.search==='?tab=refunds'&&s.rows('طلبات الاسترداد').length===2),'the refunds queue opens the refunds');
 s.csp('queues');

 srv.close();fs.rmSync(up,{recursive:true,force:true});console.log('app-admin-pay OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
