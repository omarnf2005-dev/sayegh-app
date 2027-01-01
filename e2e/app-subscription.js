// P3-U.3 (docs/migration-plan.md «P3-U: PR plan»): صفحة الاشتراك /app/subscription في jsdom على الخادم الحقيقي من web/dist-e2e/.
// يثبت: للمالك وحده (البائع بلا طلب ولا بطاقة ولا رابط)، والحالة وحدثها التالي بتوقيت بغداد والاستخدام، والباقات بأسعار الخادم ومددها،
// والإجراءات من capabilities() (الممنوع معطّل برسالة الخادم)، والترقية بمبلغ /payments/quote نفسه، والجدولة وإلغاؤها، والباقة المخالفة
// لا تُختار وتقول لماذا، والسجل، ومنذ P3-U.4 الدفع بخانة إقرار لا تُعلَّم مسبقاً، والطلبات والإيصال والاسترداد، ومعالج الإلغاء
// بالاسم حرفاً بحرف ولنهاية الفترة وحدها (د1) والتراجع، ولا إلغاء في السماح (د2)، ومنذ P3-U.6 حوار إعادة قبول الشروط، والمستندات نصاً لا HTML (وسياسة الاسترداد بقيم الإعدادات من الخادم)، والتصدير بتنبيه د5 نص الخادم حرفياً ثم حدّ العشر دقائق برسالة الخادم.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),B=require('../billing'),P=require('../payments'),{clientOf}=require('../lib/db/client-of.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const bg=t=>new Date(t).toLocaleString('en-GB',{timeZone:'Asia/Baghdad',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).replace(',','');
const IQD=n=>n.toLocaleString('en-US')+' د.ع';
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const UP=fs.mkdtempSync(path.join(require('os').tmpdir(),'sub-e2e-'));
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST,uploadDir:UP}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const id=(await call('POST','/auth/register',{store_name:'مجوهرات الاشتراك',name:'أحمد',password:'owner-pass-1'})).store_id;
 const o=await call('POST','/auth/login',{store_id:id,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',password:'seller-pass-1',role:'seller'},o.token);
 const sl=await call('POST','/auth/login',{store_id:id,name:'علي',password:'seller-pass-1'});
 const plan=async c=>(await B.getPlanByCode(db,c)),pro=await plan('pro'),basic=await plan('basic'),adv=await plan('advanced');
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__req=[];w.fetch=(u,o)=>{w.__req.push(String(u));return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};
   w.URL.createObjectURL=()=>'blob:x';w.URL.revokeObjectURL=()=>{};w.__dl=[];
   w.addEventListener('click',e=>{if(e.target&&e.target.tagName==='A'&&e.target.download){w.__dl.push(e.target.download);e.preventDefault()}},true);
   w.confirm=()=>true;if(seed)w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent===t);
  const card=n=>[...d.querySelectorAll('#sb_plans li[aria-label]')].find(l=>l.getAttribute('aria-label')===n);
  const note=()=>([...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent).join(' | '));
  return {w,d,$,click,btn,card,note}};
 const subReq=s=>s.w.__req.filter(u=>/\/subscription(\/|$|\?)/.test(u)&&!/entitlement/.test(u));

 // 1) البائع: لا صفحة ولا طلب، ولا بطاقة في «الإدارة»، ولا رابط في الشريط
 let s=await screen('/app/subscription',seedFor(sl));
 assert.ok(await until(()=>/المالك وحده يدير اشتراك المتجر/.test(s.d.body.textContent)),'seller: owner only');
 await wait(300);assert.deepEqual(subReq(s),[],'no subscription request for the seller');
 assert.ok(await until(()=>s.$('#subbar')),'the bar');assert.equal(s.$('#subbar a'),null,'no link in the bar for the seller');
 s.w.close();
 s=await screen('/app/settings',seedFor(sl));assert.ok(await until(()=>s.$('h1')&&s.$('h1').textContent==='الإدارة'));
 assert.ok(![...s.d.querySelectorAll('main a')].some(a=>/الاشتراك/.test(a.textContent)),'no card for the seller');s.w.close();
 s=await screen('/app/settings',seedFor(o));assert.ok(await until(()=>[...s.d.querySelectorAll('main a')].some(a=>a.getAttribute('href')==='/app/subscription'&&/^الاشتراك/.test(a.textContent))),'the owner\'s card');
 assert.ok(await until(()=>s.$('#subbar a')&&s.$('#subbar a').getAttribute('href')==='/app/subscription'&&s.$('#subbar a').textContent==='الاشتراك'),'the owner\'s link in the bar');s.w.close();

 // 2) التجربة: الحالة وحدثها التالي والاستخدام، والباقات بأسعار الخادم، والترقية والجدولة ممنوعتان برسالة الخادم
 const sub0=await B.getSubscription(db,id);
 s=await screen('/app/subscription',seedFor(o));
 assert.ok(await until(()=>s.$('#sb_status')),'the status card');
 assert.ok(/تجربة/.test(s.$('#sb_status_t').textContent),'trial tag');
 assert.equal(s.$('#sb_next').textContent,'تنتهي التجربة المجانية '+bg(sub0.trial_ends_at)+'.');
 assert.ok(/الفروع: 1 من 10 · المستخدمون: 2 من 20/.test(s.$('#sb_status').textContent),'usage against the trial plan: '+s.$('#sb_status').textContent);
 assert.deepEqual([...s.d.querySelectorAll('#sb_plans li[aria-label]')].map(l=>l.getAttribute('aria-label')),['الأساسية','الاحترافية','المتقدمة'],'the visible plans in order');
 const view=await call('GET','/subscription',null,o.token);
 for(const p of view.plans){const c=s.card(p.name);assert.ok(c.textContent.includes(IQD(p.prices.month)+' · شهري'),p.name+' month price');}
 assert.ok(s.btn('ترقية الآن',s.card('الاحترافية')).disabled&&s.btn('جدولة للتجديد التالي',s.card('الاحترافية')).disabled,'both disabled in the trial');
 assert.deepEqual([...s.$('#sb_refused').querySelectorAll('li')].map(l=>l.textContent),['الترقية: '+view.capabilities.upgrade.message,'الجدولة: '+view.capabilities.schedule.message],'the server\'s messages');
 s.click(s.btn('سنوي'));assert.ok(await until(()=>s.card('المتقدمة').textContent.includes(IQD(view.plans.find(p=>p.code==='advanced').prices.year)+' · سنوي')),'yearly prices from the server');
 assert.equal(s.btn('سنوي').getAttribute('aria-pressed'),'true');
 s.w.close();

 // 3) مدفوع: الترقية بمبلغ الخادم، والجدولة وإلغاؤها، والسجل
 await B.activate(db,id,{planId:pro.id,period:'month',now:Date.now()});
 const sub1=await B.getSubscription(db,id);
 s=await screen('/app/subscription',seedFor(o));
 assert.ok(await until(()=>s.$('#sb_status')&&/فعّال/.test(s.$('#sb_status_t').textContent)),'active');
 assert.equal(s.$('#sb_next').textContent,'تنتهي الفترة المدفوعة '+bg(sub1.period_end)+'، ثم مهلة السماح حتى '+bg(sub1.grace_ends_at)+'.');
 assert.ok(/باقتك الحالية/.test(s.card('الاحترافية').textContent),'current badge');assert.equal(s.btn('ترقية الآن',s.card('الاحترافية')),undefined,'no actions on the current plan');
 assert.equal(s.$('#sb_refused'),null,'nothing refused now');
 const q=await call('GET','/payments/quote?kind=upgrade&plan_id='+adv.id,null,o.token);
 s.click(s.btn('ترقية الآن',s.card('المتقدمة')));
 assert.ok(await until(()=>s.$('#sb_amount')&&s.$('#sb_amount').textContent==='المبلغ: '+IQD(q.amount_iqd)+'، ويمتد الاشتراك حتى '+bg(q.new_period_end)+'.'),'the upgrade quote (P3-U.4: in the payment panel): '+((s.$('#sb_amount')||{}).textContent));
 assert.ok(/الدفع: ترقية المتقدمة/.test(s.$('#sb_pay_t').textContent));
 assert.equal((await B.getSubscription(db,id)).plan_id,pro.id,'a quote changes nothing');
 assert.equal((await call('GET','/payments/orders',null,o.token)).orders.length,0,'and creates no order');
 s.click(s.btn('إغلاق',s.$('#sb_pay')));assert.ok(await until(()=>!s.$('#sb_pay')),'closed');
 s.click(s.btn('سنوي'));assert.ok(await until(()=>s.btn('سنوي').getAttribute('aria-pressed')==='true'));
 s.click(s.btn('جدولة للتجديد التالي',s.card('الأساسية')));
 assert.ok(await until(()=>s.$('#sb_pending')&&s.$('#sb_pending').textContent==='مجدولة للدفع التالي: الأساسية (سنوي)'),'scheduled for the period shown: '+s.note());
 const sch=await B.getSubscription(db,id);assert.equal(sch.pending_plan_id,basic.id,'on the server');assert.equal(sch.pending_period,'year');
 s.click(s.btn('إلغاء الجدولة'));assert.ok(await until(()=>!s.$('#sb_pending')&&/أُلغيت الجدولة/.test(s.note())),'unscheduled');
 assert.equal((await B.getSubscription(db,id)).pending_plan_id,null);
 assert.ok(await until(()=>s.$('#sb_hist tbody')),'history');
 const rows=[...s.d.querySelectorAll('#sb_hist tbody tr')].map(r=>[...r.cells].map(c=>c.textContent));
 assert.deepEqual(rows.slice(0,2).map(r=>[r[1],r[2]]),[['إلغاء الجدولة','المتجر'],['جدولة تغيير الباقة','المتجر']],'the newest first, by the store: '+JSON.stringify(rows));
 assert.ok(rows.some(r=>r[1]==='تفعيل الاشتراك')&&rows.some(r=>r[1]==='بدء التجربة'),'activation and trial');
 s.w.close();

 // 4) باقة لا تتسع للاستخدام: معروضة بمخالفتها ولا تُختار
 for(const n of ['سعد','زيد','هادي'])await call('POST','/users',{name:n,password:'seller-pass-1',role:'seller'},o.token);
 s=await screen('/app/subscription',seedFor(o));
 assert.ok(await until(()=>s.card('الأساسية')&&/لا تتسع لاستخدامك الحالي: المستخدمون 5 من 3/.test(s.card('الأساسية').textContent)),'violation: '+(s.card('الأساسية')||{}).textContent);
 assert.ok(s.btn('جدولة للتجديد التالي',s.card('الأساسية')).disabled&&s.btn('ترقية الآن',s.card('الأساسية')).disabled,'not selectable');
 assert.ok(!s.btn('جدولة للتجديد التالي',s.card('المتقدمة')).disabled,'the others are');

 // 5) المستندات نصاً لا HTML، وغير المنشور برسالة الخادم
 const now=Date.now();
 await clientOf(db).run("INSERT INTO legal_documents(id,kind,version,title,body,status,published_at,created_at) VALUES(?,?,1,?,?,'published',?,?)",[crypto.randomUUID(),'terms','شروط الخدمة','<b>بند</b> أول\nبند ثانٍ',now,now]);
 s.click(s.btn('الشروط'));
 assert.ok(await until(()=>s.$('#sb_doc_text')&&s.$('#sb_doc_text').textContent==='<b>بند</b> أول\nبند ثانٍ'),'the text as text');
 assert.equal(s.$('#sb_doc_text b'),null,'no markup rendered');assert.ok(/الإصدار 1 · نُشر /.test(s.$('#sb_docs').textContent));
 s.click(s.btn('سياسة الاسترداد'));
 const ref=await call('GET','/legal/current?kind=refund',null,o.token);
 assert.ok(await until(()=>s.$('#sb_doc_text')&&s.$('#sb_doc_text').textContent===ref.text),'the refund policy with the settings filled in by the server');
 assert.ok(!/\{[a-z_]+\}/.test(ref.text),'no unfilled variable');
 s.click(s.btn('الخصوصية'));assert.ok(await until(()=>/لا يوجد مستند منشور/.test(s.$('#sb_docs').textContent)&&!s.$('#sb_doc_text')),'no privacy document published');

 // 6) التصدير: تنبيه د5 نص الخادم حرفياً، والتنزيل، ثم حدّ العشر دقائق برسالة الخادم
 const NOTICE=fs.readFileSync(path.join(__dirname,'..','lib','domain','export.ts'),'utf8').match(/const NOTICE = '([^']+)'/)[1];
 assert.equal(s.$('#sb_notice').textContent,NOTICE,'the server\'s notice, before the download');
 s.click(s.btn('تنزيل بيانات المتجر'));
 const day=new Date().toISOString().slice(0,10);
 assert.ok(await until(()=>s.w.__dl.length===1&&/نُزّل الملف dhahab-export-/.test(s.note())),'downloaded: '+s.note());
 assert.equal(s.w.__dl[0],'dhahab-export-'+day+'.json');
 s.click(s.btn('تنزيل بيانات المتجر'));
 assert.ok(await until(()=>/يُصدَّر المتجر مرة كل 10 دقائق/.test(s.note())),'the limit, in the server\'s words: '+s.note());
 assert.equal(s.w.__dl.length,1);
 s.w.close();


 // 7) P3-U.4: الاشتراك من التجربة: المبلغ، ثم الطلب، ثم طرق الاستلام و«نسخ»، ثم الإثبات بخانة إقرار لا تُعلَّم مسبقاً ولا يُرسل قبلها
 await P.saveMethod(db,{kind:'mastercard',label:'بطاقة المالك',account_holder:'صاحب المنصة',account_ref:'5555 4444 3333 1111',instructions:'حوّل المبلغ ثم أرسل الإيصال'});
 const X=(await call('POST','/auth/register',{store_name:'مجوهرات الدفع',name:'سارة',password:'owner-pass-1',accept_legal:true})).store_id;
 const xo=await call('POST','/auth/login',{store_id:X,name:'سارة',password:'owner-pass-1'});
 const xView=await call('GET','/subscription',null,xo.token),proMonth=xView.plans.find(p=>p.code==='pro').prices.month;
 s=await screen('/app/subscription',seedFor(xo));
 assert.ok(await until(()=>s.card('الاحترافية')&&s.btn('اشتراك',s.card('الاحترافية'))),'subscribe from the trial');
 assert.ok(s.btn('اشتراك',s.card('المتقدمة'))&&!s.btn('اشتراك',s.card('المتقدمة')).disabled);
 s.click(s.btn('اشتراك',s.card('الاحترافية')));
 assert.ok(await until(()=>s.$('#sb_amount')&&s.$('#sb_amount').textContent.startsWith('المبلغ: '+IQD(proMonth)+'، ويمتد الاشتراك حتى ')),'the server\'s amount: '+((s.$('#sb_amount')||{}).textContent));
 assert.equal((await call('GET','/payments/orders',null,xo.token)).orders.length,0,'no order before the owner asks');
 s.click(s.btn('إنشاء طلب الدفع'));
 assert.ok(await until(()=>s.$('#sb_order')&&s.$('#sb_methods li')),'the order and the methods');
 const ord=(await call('GET','/payments/orders',null,xo.token)).orders[0];
 assert.equal(ord.status,'pending');assert.equal(ord.amount_iqd,proMonth);assert.equal(ord.kind,'subscribe');
 assert.equal(s.$('#sb_order').textContent,'طلب الدفع صالح حتى '+bg(ord.expires_at)+'. ادفع '+IQD(proMonth)+' بإحدى الطرق، ثم أكّد الدفع.');
 assert.ok(/بطاقة المالك/.test(s.$('#sb_methods').textContent)&&/باسم: صاحب المنصة/.test(s.$('#sb_methods').textContent)&&s.$('#sb_methods code').textContent==='5555 4444 3333 1111','the method to pay to');
 let copied='';s.w.navigator.clipboard={writeText:async t=>{copied=t}};
 s.click(s.btn('نسخ',s.$('#sb_methods')));assert.ok(await until(()=>copied==='5555 4444 3333 1111'&&/نُسخ الرقم/.test(s.note())),'copied');
 assert.equal(s.$('#pf_ack').checked,false,'the acknowledgement is never ticked in advance');
 const set=(q,v)=>{const el=s.$(q),Pr=el.tagName==='SELECT'?s.w.HTMLSelectElement.prototype:el.tagName==='TEXTAREA'?s.w.HTMLTextAreaElement.prototype:s.w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(Pr,'value').set.call(el,v);el.dispatchEvent(new s.w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
 const methodId=(await call('GET','/payments/methods',null,xo.token)).methods[0].id;
 assert.ok(await until(()=>[...s.$('#pf_m').options].some(x=>x.value===methodId)),'the methods in the proof form');
 set('#pf_m',methodId);set('#pf_ref','zc-778899');
 const png=new s.w.File([new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3,4])],'r.png',{type:'image/png'});
 Object.defineProperty(s.$('#pf_file'),'files',{value:[png],configurable:true});s.$('#pf_file').dispatchEvent(new s.w.Event('change',{bubbles:true}));
 const posts=()=>s.w.__req.filter(u=>u.endsWith('/payments/orders/submit')).length;
 await wait(60);s.click(s.$('#sb_proof button[type=submit]'));
 assert.ok(await until(()=>s.note().includes('يجب الاطلاع على سياسة الاسترداد والموافقة عليها قبل الإرسال')),'unticked: the server\'s message, before any request: '+s.note());
 assert.equal(posts(),0,'nothing sent');
 s.click(s.$('#pf_ack'));assert.ok(await until(()=>s.$('#pf_ack').checked),'the owner ticks it');
 await wait(60);s.click(s.$('#sb_proof button[type=submit]'));
 assert.ok(await until(()=>s.$('#sb_sent')),'sent: '+s.note());
 assert.equal(s.$('#sb_sent').textContent,'أُرسل تأكيد الدفع، وحالة الطلب: بانتظار المراجعة. يصلك القرار بعد مراجعة إدارة المنصة.');
 const sb=await clientOf(db).one('SELECT reference_no,amount_claimed,policy_version FROM payment_submissions WHERE order_id=?',[ord.id]);
 assert.deepEqual([sb.reference_no,sb.amount_claimed],['ZC-778899',proMonth],'upper-cased reference and the amount');
 assert.equal(sb.policy_version,1,'the policy version the owner acknowledged');
 assert.ok(await until(()=>[...s.d.querySelectorAll('#sb_orders li')].some(l=>/بانتظار المراجعة/.test(l.textContent))),'the orders list shows it');
 s.w.close();

 // 8) المعتمد: الإيصال، وطلب الاسترداد للمعتمدة وحدها برفضه قبل الطلب، ثم طلبه في الخادم
 await P.approveOrder(db,ord.id,{actor:'مدير'});
 const rno=(await call('GET','/payments/orders',null,xo.token)).orders[0].receipt_no;
 s=await screen('/app/subscription',seedFor(xo));
 const oli=()=>[...s.d.querySelectorAll('#sb_orders li')].find(l=>/معتمد/.test(l.textContent));
 assert.ok(await until(()=>oli()&&s.btn('الإيصال',oli())),'approved, with its receipt');
 s.click(s.btn('الإيصال',oli()));
 assert.ok(await until(()=>s.$('#sb_receipt')&&s.$('#sb_receipt').textContent.includes(rno)&&s.$('#sb_receipt').textContent.includes(IQD(proMonth))),'the receipt');
 assert.ok(!/مدير/.test(s.$('#sb_receipt').textContent),'no admin name in the store\'s receipt');
 s.click(s.btn('طلب استرداد',oli()));assert.ok(await until(()=>s.$('#sb_refund')));
 s.click(s.$('#sb_refund button[type=submit]'));assert.ok(await until(()=>s.note().includes('اختر سبب الاسترداد')),'reason first');
 set('#rf_r','duplicate');set('#rf_d','دفعت مرتين');await wait(60);s.click(s.$('#sb_refund button[type=submit]'));
 assert.ok(await until(()=>/أُرسل طلب الاسترداد/.test(s.note())&&/طلب استرداد: تكرار الدفع · بانتظار المراجعة/.test(oli().textContent)),'requested: '+s.note());
 assert.equal(s.btn('طلب استرداد',oli()),undefined,'only one open refund per payment');
 assert.equal((await call('GET','/refunds',null,xo.token)).refunds[0].reason,'duplicate');
 s.w.close();

 // 9) معالج الإلغاء: العواقب وسياسة الاسترداد، والاسم حرفاً بحرف، ولنهاية الفترة وحدها (د1)، ثم التراجع
 const sx=await B.getSubscription(db,X);
 s=await screen('/app/subscription',seedFor(xo));
 assert.ok(await until(()=>s.$('#sb_cancel')&&s.btn('إلغاء الاشتراك',s.$('#sb_cancel'))&&!s.btn('إلغاء الاشتراك',s.$('#sb_cancel')).disabled),'cancel is possible when paid and active');
 s.click(s.btn('إلغاء الاشتراك',s.$('#sb_cancel')));
 const rtext=(await call('GET','/legal/current?kind=refund',null,xo.token)).text;
 assert.ok(await until(()=>s.$('#sb_policy')&&s.$('#sb_policy').textContent===rtext),'the refund policy in the wizard');
 assert.ok(s.$('#sb_conseq').textContent.includes(bg(sx.period_end)),'until the end of the paid period');
 assert.ok(![...s.$('#sb_wizard').querySelectorAll('button,input,label')].some(x=>/الآن|فوراً/.test(x.textContent)),'no cancel-now path (d1)');
 const ok=()=>s.btn('تأكيد الإلغاء',s.$('#sb_wizard'));
 assert.ok(ok().disabled,'disabled before the reason and the name');
 set('#cn_r','السعر');set('#cn_name','مجوهرات الدفع ');await wait(60);assert.ok(ok().disabled,'a trailing space is not the name');
 set('#cn_name','مجوهرات  الدفع');await wait(60);assert.ok(ok().disabled,'nor a double space');
 set('#cn_name','مجوهرات الدفع');assert.ok(await until(()=>!ok().disabled),'the exact name');
 s.click(ok());
 assert.ok(await until(()=>s.$('#sb_cancelled')),'cancelled: '+s.note());
 const sc=await B.getSubscription(db,X);assert.equal(sc.cancel_at_period_end,true);assert.equal(sc.period_end,sx.period_end,'at the end of the period, not now');
 assert.ok(/إلغاء مجدول/.test(s.$('#sb_status_t').textContent),'the status follows');
 s.click(s.btn('التراجع عن الإلغاء'));assert.ok(await until(()=>!s.$('#sb_cancelled')&&s.btn('إلغاء الاشتراك',s.$('#sb_cancel'))),'undone');
 assert.equal((await B.getSubscription(db,X)).cancel_at_period_end,false);
 s.w.close();
 // في السماح لا إلغاء (د2): الزر معطّل برسالة الخادم
 db.prepare('UPDATE subscriptions SET period_end=?,grace_ends_at=? WHERE store_id=?').run(Date.now()-3600e3,Date.now()+3*864e5,X);
 const gv=await call('GET','/subscription',null,xo.token);
 s=await screen('/app/subscription',seedFor(xo));
 assert.ok(await until(()=>s.$('#sb_cancel_no')&&s.$('#sb_cancel_no').textContent===gv.capabilities.cancel.message),'grace: no cancel, the server\'s message');
 assert.ok(s.btn('إلغاء الاشتراك',s.$('#sb_cancel')).disabled);
 // وطلب دفع مفتوح يُلغى
 const op2=(await call('POST','/payments/orders',{kind:'renew',plan_id:xView.plans.find(p=>p.code==='pro').id,period:'month'},xo.token)).order;
 s.w.close();s=await screen('/app/subscription',seedFor(xo));
 const pli=()=>[...s.d.querySelectorAll('#sb_orders li')].find(l=>/بانتظار الدفع/.test(l.textContent));
 assert.ok(await until(()=>pli()&&s.btn('إلغاء الطلب',pli())),'the open order');
 assert.equal(s.btn('طلب استرداد',pli()),undefined,'no refund request for an order not approved');
 assert.equal(s.btn('الإيصال',pli()),undefined,'nor a receipt');
 s.click(s.btn('إلغاء الطلب',pli()));assert.ok(await until(()=>/أُلغي طلب الدفع/.test(s.note())),'cancelled');
 assert.equal((await call('GET','/payments/order?id='+op2.id,null,xo.token)).order.status,'cancelled');
 s.w.close();

 // 10) P3-U.6: حوار إعادة قبول الشروط. مستند نُشر بطلب إعادة الموافقة يفتح الحوار للمالك، والخانة غير معلَّمة، و«لاحقاً» يبقي سطراً،
 // والبائع سطر وحده، والموافقة تُسجَّل في الخادم فتعود كتابات المالك، والإصدار القديم يرفضه الخادم برسالته ثم يُعرض الجديد
 const ins=(kind,v,title,body,re)=>clientOf(db).run("INSERT INTO legal_documents(id,kind,version,title,body,status,requires_reacceptance,published_at,created_at) VALUES(?,?,?,?,?,'published',?,?,?)",[crypto.randomUUID(),kind,v,title,body,re?1:0,Date.now(),Date.now()]);
 const mx=(await clientOf(db).one("SELECT MAX(version) v FROM legal_documents WHERE kind='terms'")).v;
 await ins('terms',mx+1,'شروط الخدمة المحدّثة','<i>بند</i> جديد\nبند آخر',true);
 await call('POST','/users',{name:'منى',password:'seller-pass-1',role:'seller'},xo.token).then(r=>assert.equal(r.error,'LEGAL_REACCEPT_REQUIRED','the server refuses the owner\'s direct writes: '+JSON.stringify(r)));
 s=await screen('/app/',seedFor(xo));
 assert.ok(await until(()=>s.$('#ra_dlg')),'the dialog opens for the owner');
 assert.equal(s.$('#ra_t').textContent,'نُشرت شروط جديدة تنتظر موافقتك');
 assert.ok(s.$('#ra_dlg').textContent.includes('البيع والمزامنة مستمرّان. وتعديل الإعدادات وغيرها من كتابات المالك ينتظر موافقتك.'));
 const art=s.$('#ra_dlg article[data-doc=terms]');assert.ok(art,'the document');
 assert.ok(art.textContent.includes('<i>بند</i> جديد\nبند آخر')&&!art.querySelector('i'),'its text as text');
 assert.ok(art.textContent.includes('الإصدار '+(mx+1)+' · نُشر '),'its version and date');
 assert.equal(s.$('#ra_ack').checked,false,'the box is not ticked for the owner');
 assert.equal(s.$('label[for=ra_ack]').textContent,'قرأتُ المستندات أعلاه وأوافق عليها.');
 assert.ok(s.btn('موافقة',s.$('#ra_dlg')).disabled,'nothing to accept before the box');
 // التنقّل داخل التطبيق والحوار مفتوح: يبقى مفتوحاً في الشاشة التالية والخانة غير معلَّمة
 s.$('#ra_ack').click();assert.equal(s.$('#ra_ack').checked,true);
 s.click([...s.d.querySelectorAll('nav a')].find(x=>x.textContent.startsWith('المخزون')));
 assert.ok(await until(()=>s.w.location.pathname==='/app/inventory'&&s.$('#ra_dlg')&&s.$('#ra_ack').checked===false),'still open on the next screen, the box not ticked');
 s.click(s.btn('لاحقاً',s.$('#ra_dlg')));
 assert.ok(await until(()=>!s.$('#ra_dlg')&&s.$('#ra_line')),'later: closed, with a line');
 assert.ok(s.$('#ra_line').textContent.startsWith('نُشرت شروط جديدة تنتظر موافقتك'));
 s.click(s.btn('مراجعة والموافقة',s.$('#ra_line')));assert.ok(await until(()=>s.$('#ra_dlg')),'opened again');
 // جهاز البائع
  // الإصدار القديم: نُشر أحدث والحوار مفتوح
 await ins('terms',mx+2,'شروط الخدمة الأحدث','بند أحدث',true);
 const tick=()=>{s.$('#ra_ack').click()};
 tick();assert.ok(await until(()=>!s.btn('موافقة',s.$('#ra_dlg')).disabled),'the box ticked by the owner');
 s.click(s.btn('موافقة',s.$('#ra_dlg')));
 assert.ok(await until(()=>/إصدار المستند غير حالي — حدّث الصفحة/.test(s.$('#ra_dlg').textContent)),'the server\'s message for an old version');
 assert.ok(await until(()=>s.$('#ra_dlg article[data-doc=terms]').textContent.includes('بند أحدث')),'then the current one');
 assert.equal((await call('GET','/legal/status',null,xo.token)).pending.length,1,'nothing recorded');
 if(!s.$('#ra_ack').checked)tick();
 s.click(s.btn('موافقة',s.$('#ra_dlg')));
 assert.ok(await until(()=>!s.$('#ra_dlg')&&s.$('#ra_done')&&s.$('#ra_done').textContent==='سُجّلت موافقتك، شكراً.'),'accepted');
 assert.equal((await call('GET','/legal/status',null,xo.token)).pending.length,0,'recorded in the server');
 const acc=await clientOf(db).one("SELECT version FROM legal_acceptances WHERE store_id=? AND kind='terms' ORDER BY version DESC LIMIT 1",[X]);
 assert.equal(acc.version,mx+2,'for the version shown');
 const made=await call('POST','/users',{name:'منى',password:'seller-pass-1',role:'seller'},xo.token);assert.ok(!made.error,'the owner\'s writes are back: '+JSON.stringify(made));
 s.w.close();
 // البائع: سطر وحده بلا حوار ولا زر، ومستند لم يوافَق عليه بلا طلب إعادة: للمالك سطر بلا حوار، وللبائع لا شيء
 await ins('terms',mx+3,'شروط الخدمة م3','بند',true);
 const xs=await call('POST','/auth/login',{store_id:X,name:'منى',password:'seller-pass-1'});
 s=await screen('/app/',seedFor(xs));
 assert.ok(await until(()=>s.$('#ra_line')),'the seller\'s line');
 assert.equal(s.$('#ra_line').textContent,'نُشرت شروط جديدة تنتظر موافقة مالك المتجر. البيع والمزامنة مستمرّان.');
 assert.equal(s.$('#ra_dlg'),null);assert.equal(s.btn('مراجعة والموافقة'),undefined,'no accept for the seller');
 s.w.close();
 await call('POST','/legal/accept',{docs:[{kind:'terms',version:mx+3}]},xo.token);
 await ins('privacy',1,'سياسة الخصوصية','نص الخصوصية',false);
 s=await screen('/app/',seedFor(xo));
 assert.ok(await until(()=>s.$('#ra_line')),'the owner\'s line for a document never accepted');
 assert.ok(s.$('#ra_line').textContent.startsWith('مستندات منشورة لم توافق عليها بعد'));await wait(300);assert.equal(s.$('#ra_dlg'),null,'no dialog: nothing waits on it');
 s.click(s.btn('مراجعة والموافقة',s.$('#ra_line')));assert.ok(await until(()=>s.$('#ra_dlg')&&s.$('#ra_t').textContent==='مستندات منشورة لم توافق عليها بعد'));
 assert.ok(s.$('#ra_dlg').textContent.includes('لا يتوقف شيء في المتجر، ويمكنك مراجعتها والموافقة عليها الآن.'));
 s.w.close();
 s=await screen('/app/',seedFor(xs));await wait(600);assert.equal(s.$('#ra_line'),null,'nothing for the seller');s.w.close();
 srv.close();fs.rmSync(UP,{recursive:true,force:true});console.log('app-subscription OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
