// P3-U.3 (docs/migration-plan.md «P3-U: PR plan»): صفحة الاشتراك /app/subscription في jsdom على الخادم الحقيقي من web/dist-e2e/.
// يثبت: للمالك وحده (البائع بلا طلب ولا بطاقة ولا رابط)، والحالة وحدثها التالي بتوقيت بغداد والاستخدام، والباقات بأسعار الخادم ومددها،
// والإجراءات من capabilities() (الممنوع معطّل برسالة الخادم)، والترقية بمبلغ /payments/quote نفسه، والجدولة وإلغاؤها، والباقة المخالفة
// لا تُختار وتقول لماذا، والسجل، والمستندات نصاً لا HTML (وسياسة الاسترداد بقيم الإعدادات من الخادم)، والتصدير بتنبيه د5 نص الخادم حرفياً ثم حدّ العشر دقائق برسالة الخادم.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),{JSDOM,ResourceLoader}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),B=require('../billing'),{clientOf}=require('../lib/db/client-of.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const bg=t=>new Date(t).toLocaleString('en-GB',{timeZone:'Asia/Baghdad',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).replace(',','');
const IQD=n=>n.toLocaleString('en-US')+' د.ع';
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const id=(await call('POST','/auth/register',{store_name:'مجوهرات الاشتراك',name:'أحمد',password:'owner-pass-1'})).store_id;
 const o=await call('POST','/auth/login',{store_id:id,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',password:'seller-pass-1',role:'seller'},o.token);
 const sl=await call('POST','/auth/login',{store_id:id,name:'علي',password:'seller-pass-1'});
 const plan=async c=>(await B.getPlanByCode(db,c)),pro=await plan('pro'),basic=await plan('basic'),adv=await plan('advanced');
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,beforeParse(w){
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
 assert.ok(await until(()=>s.note().includes('مبلغ الترقية إلى المتقدمة للمدة الباقية: '+IQD(q.amount_iqd)+'، وتبقى نهاية الفترة '+bg(q.new_period_end)+'.')),'the upgrade quote: '+s.note());
 assert.equal((await B.getSubscription(db,id)).plan_id,pro.id,'a quote changes nothing');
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

 srv.close();console.log('app-subscription OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
