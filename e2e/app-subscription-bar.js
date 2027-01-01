// P3-U.2 (docs/migration-plan.md «P3-U: PR plan»): شريط حالة الاشتراك تحت الترويسة، ورفض الكتابة في القراءة فقط، في jsdom على الخادم
// الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: نص الشريط في كل حالة (التجربة، والإلغاء المجدول، والسماح، والقراءة فقط، والمنتهي،
// والموقوف، والفعّال بلا شريط) للمالك وللبائع («تواصل مع مالك المتجر» لغير المالك)، والتواريخ بتوقيت بغداد؛ وأن الشريط لا يمنع
// المزامنة ولا الإرسال (د6، شرط المنسّق على #340): عملية في الطابور تُرسل والمتجر للقراءة فقط، وبعدها تُقرأ الحالة؛ وأن عملية جديدة
// تُرفض برسالة الخادم ولا تُكتب، وتُقبل في الدقائق الخمس بعد بدء القراءة؛ وأن إرجاع ساعة الجهاز دون اتصال لا يفتح الكتابة؛ وأن
// التصريح بعد valid_until يقول متى آخر تحقق؛ وأن الجهاز يتبع الخادم متى قرأ منه (تجديد على جهاز آخر يفتح الكتابة). ومنذ P3-U.5
// أزرار الكتابة معطّلة في القراءة فقط بسببها، والميزة التي ليست في الباقة بشارة في الأقسام وملاحظة في شاشتها وأزرارها معطّلة.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),B=require('../billing');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e'),DAY=864e5,MIN=6e4;
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),_m:m}};
const bg=t=>new Date(t).toLocaleString('en-GB',{timeZone:'Asia/Baghdad',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).replace(',','');
const bgd=t=>new Date(t).toLocaleDateString('en-GB',{timeZone:'Asia/Baghdad',day:'2-digit',month:'2-digit',year:'numeric'});
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const pro=(await B.getPlanByCode(db,'pro')).id;
 // متجر بمالك وبائع، وأسعار اليوم قبل أي تغيير في الاشتراك
 const mkStore=async(name)=>{
  const id=(await call('POST','/auth/register',{store_name:name,name:'أحمد',password:'owner-pass-1'})).store_id;
  const o=await call('POST','/auth/login',{store_id:id,name:'أحمد',password:'owner-pass-1'});
  await call('POST','/sync/push',{device:'d',ops:[{op_id:C.uid(),type:'price.set',payload:{prices:{18:110000,21:129500,24:148000}},t:Date.now(),sid:id}]},o.token);
  await call('POST','/users',{name:'علي',password:'seller-pass-1',role:'seller'},o.token);
  const sl=await call('POST','/auth/login',{store_id:id,name:'علي',password:'seller-pass-1'});
  return {id,o,sl};
 };
 const subSet=(id,cols)=>{const k=Object.keys(cols);db.prepare('UPDATE subscriptions SET '+k.map(c=>c+'=?').join(',')+' WHERE store_id=?').run(...k.map(c=>cols[c]),id)};
 const seedFor=(x,f)=>{const s=mem();C.applyLogin(s,x);if(f)C.update(s,f);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(p,seed,{off=false,ent=null,clock=null}={})=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__push=0;w.fetch=(u,o)=>{if(w.__off)return Promise.reject(new TypeError('offline'));if(String(u).endsWith('/sync/push'))w.__push++;return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};
   if(clock!=null){const D=w.Date;w.__clock=clock;w.Date.now=()=>w.__clock}
   w.confirm=()=>true;if(seed)w.localStorage.setItem(C.KEY,seed);if(ent)w.localStorage.setItem(C.ENT_KEY,ent)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY)||'null');
  const bar=()=>{const b=$('#subbar');if(!b)return '';const a=b.querySelector('a');return b.textContent.slice(0,a?b.textContent.length-a.textContent.length:undefined)}; // P3-U.3: بلا رابط «الاشتراك» للمالك
  const ws={getItem:k=>w.localStorage.getItem(k),setItem:(k,v)=>w.localStorage.setItem(k,v)};
  return {w,d,$,click,stored,bar,ws}};
 const read=s=>until(()=>s.stored().readSid===s.stored().auth.store_id&&C.readSaved(s.ws).stores[s.stored().auth.store_id]);

 // 1) تجربة جديدة: المالك والبائع يريان الأيام الباقية وتاريخ النهاية بتوقيت بغداد، ولا «تواصل» للمالك
 const T=await mkStore('مجوهرات الشريط');
 const tEnd=(await B.getSubscription(db,T.id)).trial_ends_at;
 let s=await screen('/app/',seedFor(T.o));await read(s);
 assert.ok(await until(()=>s.bar()==='التجربة المجانية: المتبقي 14 يوماً، وتنتهي '+bgd(tEnd)+'.'),'trial bar: '+s.bar());
 assert.equal(s.$('#subbar').getAttribute('role'),'status');assert.ok(s.$('#subbar svg'),'an icon with the text');
 assert.ok(s.$('#subbar').compareDocumentPosition(s.$('header'))&s.w.Node.DOCUMENT_POSITION_PRECEDING,'under the header');
 s.w.close();
 subSet(T.id,{trial_ends_at:Date.now()+DAY+3600e3});
 s=await screen('/app/',seedFor(T.sl));await read(s);
 assert.ok(await until(()=>/^التجربة المجانية: المتبقي يومان، وتنتهي /.test(s.bar())),'two days, for the seller too: '+s.bar());s.w.close();
 subSet(T.id,{trial_ends_at:Date.now()+3600e3});
 s=await screen('/app/',seedFor(T.o));await read(s);
 assert.ok(await until(()=>/^التجربة المجانية: المتبقي يوم واحد، /.test(s.bar())),'one day');s.w.close();

 // 2) القراءة فقط بعد التجربة: الشريط، والطابور القائم يُرسل (لا يمنع الشريط المزامنة ولا الإرسال)، وعملية جديدة تُرفض ولا تُكتب
 const roAt=Date.now()-2*DAY;subSet(T.id,{trial_ends_at:roAt});
 const queued={op_id:C.uid(),type:'attempt.log',payload:{kind:'unstamped',detail:'قبل القراءة'},t:roAt-DAY,sid:T.id};
 const late={op_id:C.uid(),type:'attempt.log',payload:{kind:'unstamped',detail:'بعد القراءة'},t:roAt+DAY,sid:T.id};
 s=await screen('/app/prices',seedFor(T.o,x=>{x.outbox.push(queued,late)}));
 assert.ok(await until(()=>s.w.__push>0&&s.stored().outbox.length===0),'the queued op is sent although the store is read-only');
 await read(s);
 assert.ok(await until(()=>s.bar()==='المتجر للقراءة فقط منذ '+bg(roAt)+'. بياناتك محفوظة ويمكن تصديرها.'),'read-only bar for the owner: '+s.bar());
 assert.ok(await until(()=>s.stored().rej.length===1),'one refused');
 assert.equal(s.stored().rej[0].msg,C.RO_MSG,'the op made after the cutoff is refused by the server, and kept for review (not dropped): '+JSON.stringify(s.stored().rej));
 const before=s.stored().outbox.length;
 assert.ok(await until(()=>s.$('#p21')&&s.$('#p21').value),'the price form');
 const form=s.$('#p21').closest('form'),sb=form.querySelector('button[type=submit]');
 assert.ok(await until(()=>sb.disabled&&sb.title===C.RO_MSG),'P3-U.5: the write button is off with the reason');
 // وإن وصل الإرسال رغم الزر (Enter أو حالة قديمة) فالطابور يرفض والرسالة تظهر
 form.dispatchEvent(new s.w.Event('submit',{bubbles:true,cancelable:true}));
 assert.ok(await until(()=>s.$('#subref')&&s.$('#subref').textContent.startsWith(C.RO_MSG)),'the server\'s message: '+((s.$('#subref')||{}).textContent));
 assert.equal(s.$('#subref').getAttribute('role'),'alert');
 assert.equal(s.stored().outbox.length,before,'nothing queued');
 assert.throws(()=>C.enqueue(s.ws,'attempt.log',{kind:'x',detail:'y'}),e=>e instanceof C.ApiError&&e.status===402&&e.code==='SUBSCRIPTION_READONLY'&&e.message===C.RO_MSG);
 assert.equal(s.stored().outbox.length,before,'enqueue wrote nothing either');
 s.click([...s.$('#subref').querySelectorAll('button')].find(b=>b.textContent==='حسناً'));assert.ok(await until(()=>!s.$('#subref')),'dismissed');
 // إرجاع ساعة الجهاز دون اتصال لا يفتح الكتابة
 s.w.__off=true;s.w.Date.now=()=>roAt-5*DAY;s.w.dispatchEvent(new s.w.Event('dhahab:store'));
 await wait(100);assert.ok(/^المتجر للقراءة فقط/.test(s.bar()),'still read-only with the clock set back');
 assert.throws(()=>C.enqueue(s.ws,'attempt.log',{kind:'x',detail:'y'}),e=>e.code==='SUBSCRIPTION_READONLY','and the write is still refused');
 s.w.close();
 // البائع: «تواصل مع مالك المتجر»
 s=await screen('/app/',seedFor(T.sl));await read(s);
 assert.ok(await until(()=>s.bar()==='المتجر للقراءة فقط منذ '+bg(roAt)+'. بياناتك محفوظة ويمكن تصديرها.تواصل مع مالك المتجر.'),'seller: contact the owner: '+s.bar());s.w.close();
 // الدقائق الخمس بعد بدء القراءة: الكتابة مقبولة كما guardOp
 const soon=Date.now()-2*MIN;subSet(T.id,{trial_ends_at:soon});
 s=await screen('/app/',seedFor(T.o));await read(s);
 assert.ok(await until(()=>/^المتجر للقراءة فقط/.test(s.bar())));
 const op=C.enqueue(s.ws,'attempt.log',{kind:'unstamped',detail:'اختبار'});assert.ok(op.op_id,'queued within five minutes');
 s.w.close();
 // تجديد على جهاز آخر: يتبع الجهاز الخادم متى قرأ منه
 subSet(T.id,{trial_ends_at:roAt});
 s=await screen('/app/',seedFor(T.o));await read(s);assert.ok(await until(()=>/^المتجر للقراءة فقط/.test(s.bar())));
 await B.activate(db,T.id,{planId:pro,period:'month',now:Date.now()});
 s.w.dispatchEvent(new s.w.Event('dhahab:sync'));
 assert.ok(await until(()=>s.bar()===''),'active: no bar, after a read from the server');
 assert.ok(C.enqueue(s.ws,'attempt.log',{kind:'x',detail:'y'}).op_id,'and writing works again');
 s.w.close();

 // 3) الإلغاء المجدول، والسماح، والمنتهي، والموقوف
 const P=await mkStore('مجوهرات الحالات');
 await B.activate(db,P.id,{planId:pro,period:'month',now:Date.now()});
 await B.requestCancel(db,P.id,{reason:'السعر',now:Date.now()});
 const pe=(await B.getSubscription(db,P.id)).period_end;
 s=await screen('/app/',seedFor(P.o));await read(s);
 assert.ok(await until(()=>s.bar()==='الاشتراك ملغى، ويبقى فعّالاً حتى '+bg(pe)+'.'),'cancelled pending: '+s.bar());s.w.close();
 await B.undoCancel(db,P.id,{now:Date.now()});
 const ge=Date.now()+3*DAY;subSet(P.id,{period_end:Date.now()-DAY,grace_ends_at:ge});
 s=await screen('/app/',seedFor(P.sl));await read(s);
 assert.ok(await until(()=>s.bar()==='انتهت مدة الاشتراك. مهلة السماح حتى '+bg(ge)+'، ثم يصير المتجر للقراءة فقط.تواصل مع مالك المتجر.'),'grace, seller: '+s.bar());
 s.w.close();
 s=await screen('/app/',seedFor(P.o));await read(s);
 assert.ok(await until(()=>/^انتهت مدة الاشتراك\. مهلة السماح حتى .+ثم يصير المتجر للقراءة فقط\.$/.test(s.bar())),'grace, owner: no contact line');
 assert.ok(C.enqueue(s.ws,'attempt.log',{kind:'x',detail:'y'}).op_id,'grace still writes');s.w.close();
 subSet(P.id,{period_end:Date.now()-200*DAY,grace_ends_at:Date.now()-193*DAY});
 s=await screen('/app/',seedFor(P.o));await read(s);
 assert.ok(await until(()=>s.bar()==='انتهى الاشتراك. بياناتك محفوظة ويمكن تصديرها.'),'expired: '+s.bar());s.w.close();
 subSet(P.id,{period_end:Date.now()+20*DAY,grace_ends_at:Date.now()+27*DAY});
 await B.setSuspended(db,P.id,true,{now:Date.now(),reason:'اختبار'});
 s=await screen('/app/',seedFor(P.sl));await read(s);
 assert.ok(await until(()=>s.bar()==='الاشتراك موقوف — تواصل مع إدارة المنصة.تواصل مع مالك المتجر.'),'suspended: '+s.bar());s.w.close();

 // 4) تصريح قديم دون اتصال: يقول متى آخر تحقق، ولا يمنع الكتابة ما دام الاشتراك يسمح بها
 await B.setSuspended(db,P.id,false,{now:Date.now(),reason:'اختبار'});
 const old=Date.now()-8*DAY,e0=await B.entitlement(db,P.id,old),m=mem();
 C.saveEntitlement(m,{...e0,period_end:Date.now()+20*DAY,grace_ends_at:Date.now()+27*DAY},old);
 s=await screen('/app/',seedFor(P.o,x=>{x.readSid=P.id}),{off:true,ent:m.getItem(C.ENT_KEY)});
 assert.ok(await until(()=>s.bar()==='الاشتراك فعّال.آخر تحقق من الاشتراك '+bg(old)+'، ويُحدَّث عند الاتصال.'),'stale: '+s.bar());
 assert.ok(C.enqueue(s.ws,'attempt.log',{kind:'x',detail:'y'}).op_id,'a stale pass does not block writing');s.w.close();


 // 5) P3-U.5: أزرار الكتابة معطّلة في القراءة فقط بسببها، ومفعّلة في الاشتراك الفعّال، والمزامنة مستمرة
 const RW=await mkStore('مجوهرات الأزرار');
 s=await screen('/app/prices',seedFor(RW.o));await read(s);
 const upd=()=>[...s.d.querySelectorAll('main button')].find(b=>b.textContent==='تحديث الأسعار');
 assert.ok(await until(()=>upd()&&!upd().disabled&&!upd().title),'writable in the trial');s.w.close();
 subSet(RW.id,{trial_ends_at:Date.now()-DAY});
 s=await screen('/app/prices',seedFor(RW.o));await read(s);
 assert.ok(await until(()=>upd()&&upd().disabled&&upd().title===C.RO_MSG&&upd().dataset.locked==='true'),'read-only: disabled, with the server\'s reason');
 assert.ok(/^المتجر للقراءة فقط/.test(s.bar()),'and the bar says why');
 const navLinks=[...s.d.querySelectorAll('nav a')];assert.ok(navLinks.length>0&&!navLinks.some(a=>a.hasAttribute('disabled')),'navigation stays open');
 s.w.close();
 s=await screen('/app/store-settings',seedFor(RW.o));await read(s);
 const sv=()=>[...s.d.querySelectorAll('main button')].find(b=>b.textContent==='حفظ الإعدادات');
 assert.ok(await until(()=>sv()&&sv().disabled&&sv().title===C.RO_MSG),'store settings too');s.w.close();

 // 6) P3-U.5: ميزة ليست في الباقة: الشارة في الأقسام، والملاحظة في الشاشة، وأزرار الكتابة فيها معطّلة، والعملية تُرفض كما guardOp
 const BS=await mkStore('مجوهرات الأساسية'),basic=(await B.getPlanByCode(db,'basic')).id;
 await B.activate(db,BS.id,{planId:basic,period:'month',now:Date.now()});
 s=await screen('/app/workshop',seedFor(BS.o));await read(s);
 assert.ok(await until(()=>s.$('#feat_note')),'the note in a locked screen');
 assert.equal(s.$('#feat_note').firstChild.textContent,'هذه الميزة ليست في باقتك الحالية، فلا تُضاف فيها عمليات جديدة. ما سُجّل قبلُ محفوظ.');
 assert.equal(s.$('#feat_note a').getAttribute('href'),'/app/subscription','the owner\'s link');
 assert.ok(await until(()=>/تعذّر التحميل: هذه الميزة غير متاحة في باقتك الحالية — رقِّ اشتراكك لاستخدامها/.test(s.d.querySelector('main').textContent)),'the read is refused by the server, as before');
 s.w.close();
 // الأمانات تُقرأ من الحالة، فأزرارها ظاهرة ومعطّلة بسبب الميزة
 s=await screen('/app/amanat',seedFor(BS.o));await read(s);
 assert.ok(await until(()=>s.$('#feat_note')),'the note in amanat');
 const addAm=()=>[...s.d.querySelectorAll('main button')].find(b=>b.textContent==='+ أمانة');
 assert.ok(await until(()=>addAm()&&addAm().disabled&&addAm().title==='هذه الميزة غير متاحة في باقتك الحالية'),'its write buttons are off');
 const side=[...s.d.querySelectorAll('nav[aria-label=الأقسام]')][0];
 const tag=n=>[...side.querySelectorAll('a')].find(a=>a.textContent.startsWith(n));
 assert.ok(/ليست في باقتك/.test(tag('الأمانات').textContent),'amanat marked');assert.ok(/ليست في باقتك/.test(tag('التحليلات').textContent),'analytics marked');
 assert.ok(!/ليست في باقتك/.test(tag('الزبائن').textContent),'customers is in the basic plan');
 assert.throws(()=>C.enqueue(s.ws,'amanah.add',{}),e=>e instanceof C.ApiError&&e.status===403&&e.code==='FEATURE_LOCKED'&&e.message==='هذه الميزة غير متاحة في باقتك الحالية','the op is refused as guardOp does');
 assert.ok(C.enqueue(s.ws,'attempt.log',{kind:'x',detail:'y'}).op_id,'an op with no feature is not');
 const n0=s.stored().outbox.length;
 assert.throws(()=>C.enqueueMany(s.ws,[{type:'attempt.log',payload:{kind:'x',detail:'y'}},{type:'customer.set',payload:{}},{type:'po.create',payload:{}}]),e=>e.code==='FEATURE_LOCKED','a batch with one locked op is refused whole');
 assert.equal(s.stored().outbox.length,n0,'nothing of it queued');
 s.w.close();
 s=await screen('/app/workshop',seedFor(BS.sl));await read(s);
 assert.ok(await until(()=>s.$('#feat_note')&&/تواصل مع مالك المتجر/.test(s.$('#feat_note').textContent)&&!s.$('#feat_note a')),'the seller: contact the owner');s.w.close();
 s=await screen('/app/prices',seedFor(BS.o));await read(s);
 assert.ok(await until(()=>upd()&&!upd().disabled),'other screens stay writable');assert.equal(s.$('#feat_note'),null);s.w.close();
 srv.close();console.log('app-subscription-bar OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
