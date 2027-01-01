// C.2 (docs/migration-plan.md «9. P6» و«18»): قسم «الكوبونات» في لوحة مالك المنصة، في jsdom على الخادم الحقيقي. يثبت: القسم في القائمة
// للأدوار الثلاثة، والحالة الفارغة، وكوبون جديد من النموذج (الرمز بحروف صغيرة يُحفظ كبيراً، ورسالة الخادم للقيمة فوق 90)، والجدول بقيم
// الخادم (الخصم والباقات والمدد والاستعمال والانتهاء والحالة)، والتعديل قبل أول حجز، ثم القفل بعد حجز متجر (الشروط للقراءة مع سببها،
// والحدّ يرتفع)، والإيقاف بسبب في سجل التدقيق، وسجل الاستعمال، والدعم قراءة فقط، وعمود الخصم في المدفوعات. ومراقب CSP لا يلتقط شيئاً.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),A=require('../admin'),B=require('../billing'),P=require('../payments');
const {cspWatch}=require('./csp-watch.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const owner=await A.createAdmin(db,{name:'owner1',password:'admin-pass-123',role:'owner'}),sup=await A.createAdmin(db,{name:'sup1',password:'admin-pass-123',role:'support'});
 const sessionOf=async(name,a)=>{const r=await call('POST','/admin/api/login',{name,password:'admin-pass-123',code:totp(a.totp_secret)});return {token:r.token,admin:r.admin}};
 const so=await sessionOf('owner1',owner),ss=await sessionOf('sup1',sup);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),v=[],reqs=[];vc.on('jsdomError',e=>{if(!/navigation/i.test(e.message))console.error(e)});
  let watch;
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.fetch=(u,o)=>{reqs.push(((o&&o.method)||'GET')+' '+u);return fetch(new URL(u,base+'/'),o)};
   w.sessionStorage.setItem('adm_token',seed.token);w.sessionStorage.setItem('adm_admin',JSON.stringify(seed.admin));watch=cspWatch(w,base,v)}});
  const w=dom.window,d=w.document,$=s=>d.querySelector(s),text=()=>d.body.textContent;
  const type=(s,val)=>{const el=$(s);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,val);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>{assert.ok(el,'no element to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const csp=label=>{watch.scan();assert.deepEqual(v,[],'CSP ('+label+'): '+v.join(' | '))};
  const rows=sel=>[...d.querySelectorAll(sel+' tbody tr')].map(r=>[...r.cells].map(c=>c.textContent));
  const dlg=()=>$('[role=dialog]');
  const msg=()=>{const a=(dlg()||d.querySelector('main')).querySelector('[role=alert],[role=status]');return a&&a.textContent};
  return {w,d,$,text,type,click,btn,csp,rows,dlg,msg,reqs}};
 const T='section[aria-label="الكوبونات"]';
 db.prepare("INSERT INTO plans(id,code,name,internal,features,created_at) VALUES('PP','pp','احترافية',0,'{}',1)").run();
 db.prepare("INSERT INTO plan_prices(plan_id,period,price_iqd,active,version,created_at) VALUES('PP','month',50000,1,1,1)").run();
 db.prepare("INSERT INTO payment_methods(id,kind,label,active,created_at) VALUES('M1','zaincash','زين كاش',1,1)").run();

 // 1) القسم والحالة الفارغة
 let s=await screen('/app/admin/coupons',so);
 assert.ok(await until(()=>s.text().includes('لا كوبونات بعد')),'the empty state');
 assert.ok([...s.d.querySelectorAll('nav a')].some(a=>a.textContent==='الكوبونات'),'in the menu');
 assert.ok(s.text().includes('الكوبون للدفعة الأولى فقط'));
 s.csp('empty');
 // 2) كوبون جديد: رسالة الخادم للقيمة فوق الحد، ثم الحفظ
 s.click(s.btn('كوبون جديد'));assert.ok(await until(()=>s.$('#cp_t')&&s.$('#cp_t').textContent==='كوبون جديد'));
 assert.ok(s.text().includes('لا يتجاوز الخصم 90% من سعر الباقة.'),'the cap from the server');
 s.type('#cc','eid2027');s.type('#cv','95');s.type('#cm','10');s.click(s.btn('حفظ'));
 assert.ok(await until(()=>s.msg()==='النسبة من 1 إلى 90'),'the server message: '+s.msg());
 s.type('#cv','20');s.click(s.$('#cd_all'));assert.ok(await until(()=>s.$('#cd_month')));s.click(s.$('#cd_month'));s.type('#ce','2027-03-31');s.type('#cn','عرض العيد');
 s.click(s.btn('حفظ'));assert.ok(await until(()=>s.msg()==='تم حفظ الكوبون'),'saved: '+s.msg());
 assert.equal(s.$('#cp_t').textContent,'تعديل كوبون');assert.equal(s.$('#cc').value,'EID2027');
 assert.ok(await until(()=>s.text().includes('لم يُستعمل بعد')),'no use yet');
 assert.ok(await until(()=>s.rows(T).length===1));
 assert.deepEqual(s.rows(T)[0],['EID2027','20%','كل الباقات','شهري','استُعمل 0 من 10','2027-03-31','فعّال']);
 // 3) التعديل قبل أول حجز: القيمة تتغير
 s.type('#cv','25');s.click(s.btn('حفظ'));assert.ok(await until(()=>s.rows(T)[0][1]==='25%'));
 s.click(s.btn('إغلاق'));assert.ok(await until(()=>!s.dlg()));
 s.csp('saved');
 // 4) حجز متجر ثم القفل
 const reg=await call('POST','/auth/register',{store_name:'محل الكوبون',name:'مالك',password:'password-1',password_confirm:'password-1',accept_legal:true});
 const o=await P.createOrder(db,reg.store_id,null,{kind:'subscribe',plan_id:'PP',period:'month',coupon:'EID2027'});
 assert.equal(o.amount_iqd,37500);
 s=await screen('/app/admin/coupons',so);
 assert.ok(await until(()=>s.rows(T).length===1&&s.rows(T)[0][4]==='استُعمل 0 من 10 · محجوز 1'),'the reservation: '+JSON.stringify(s.rows(T)));
 s.click(s.btn('EID2027'));assert.ok(await until(()=>s.$('#cp_lock')),'the lock note');
 assert.ok(s.$('#cp_lock').textContent.includes('لا يُغيَّر الرمز'));
 assert.deepEqual(['#cc','#cv','#ck_p','#cp_all','#cd_month'].map(q=>!!s.$(q).closest('fieldset:disabled')||s.$(q).disabled),[true,true,true,true,true],'the terms read only');
 assert.equal(s.$('#cm').disabled,false,'the limit can rise');
 assert.ok(await until(()=>s.rows('[aria-labelledby=cu_t]').length===1),'the history');
 assert.deepEqual(s.rows('[aria-labelledby=cu_t]')[0].slice(0,3),['محل الكوبون','محجوز','12,500']);
 s.type('#cm','5');s.click(s.btn('حفظ'));assert.ok(await until(()=>s.msg()==='لا يُخفَّض أقصى عدد الاستعمالات'),'no lowering: '+s.msg());
 s.type('#cm','20');s.click(s.btn('حفظ'));assert.ok(await until(()=>s.msg()==='تم حفظ الكوبون'));
 // 5) الإيقاف بسبب
 s.type('#c_reason','انتهى العيد');s.click(s.btn('إيقاف'));assert.ok(await until(()=>s.btn('تفعيل')),'deactivated');
 assert.ok(await until(()=>s.rows(T)[0][6]==='موقوف'));
 const au=(await call('GET','/admin/api/audit?action=coupon.',null,so.token)).rows||(await call('GET','/admin/api/audit?action=coupon.',null,so.token)).items;
 const acts=(au||[]).map(r=>r.action);
 assert.ok(acts.includes('coupon.create')&&acts.includes('coupon.update')&&acts.includes('coupon.deactivate'),'audited: '+JSON.stringify(acts));
 assert.equal((au||[]).find(r=>r.action==='coupon.deactivate').reason,'انتهى العيد');
 s.csp('locked');
 // 6) الدعم قراءة فقط
 s=await screen('/app/admin/coupons',ss);
 assert.ok(await until(()=>s.rows(T).length===1));assert.equal(s.btn('كوبون جديد'),undefined,'no new coupon for support');
 s.click(s.btn('EID2027'));assert.ok(await until(()=>s.dlg()));assert.equal(s.btn('حفظ'),undefined);assert.equal(s.btn('تفعيل'),undefined);assert.equal(s.$('#cm').disabled,true);
 // 7) عمود الخصم في المدفوعات
 await P.submitProof(db,reg.store_id,null,{order_id:o.id,method_id:'M1',reference_no:'REF-C2',paid_at:Date.now(),amount:37500,proof:{data:Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3,4]).toString('base64')},ack_refund_policy:true},{uploadDir:require('os').tmpdir()});
 s=await screen('/app/admin/payments',so);
 assert.ok(await until(()=>s.text().includes('EID2027 −12,500')),'the discount under the amount');
 s.csp('payments');
 console.log('app-admin-coupons OK');
 srv.close();process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
