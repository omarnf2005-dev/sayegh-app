// P5-U.2 (docs/migration-plan.md «P5-U: PR plan»): قسم «التحليلات» في لوحة المنصة، في jsdom على الخادم الحقيقي بمتاجر حقيقية ولقطات حقيقية.
// يثبت: القسم في القائمة بعد «المشتركون» لأدوار المنصة الثلاثة، و?tab=، و«اليوم» (يوم بغداد افتراضاً، والحالات الثماني بأعدادها وروابطها إلى
// المشتركين، وMRR وARR و«معرّض للخسارة» والمدفوعون كأرقام الخادم، و«لا لقطة» ليوم بلا لقطة)، و«الفترة» (آخر 30 يوماً افتراضاً، والتدفقات
// ونسبة churn ومقامها في حالاته الثلاث: بلا لقطة، وصفر، وعدد، والدفعات والاستردادات، والقمع رسماً بجدوله البديل كأرقام الخادم، والفترة
// المرفوضة قبل أي طلب برسالة الخادم). ومراقب CSP (e2e/csp-watch.js) لا يلتقط شيئاً.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,ResourceLoader,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),A=require('../admin'),B=require('../billing');
const Sn=require('../lib/domain/snapshots.ts'),Mt=require('../lib/domain/metrics.ts');
const {cspWatch}=require('./csp-watch.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e'),DAY=864e5;
const money=n=>Number(n).toLocaleString('en-US');
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const owner=await A.createAdmin(db,{name:'owner1',password:'admin-pass-123',role:'owner'}),fin=await A.createAdmin(db,{name:'fin1',password:'admin-pass-123',role:'finance'}),sup=await A.createAdmin(db,{name:'sup1',password:'admin-pass-123',role:'support'});
 const now=Date.now(),pro=(await B.getPlanByCode(db,'pro')).id,today=Sn.dayOf(now);
 const mk=async(name)=>(await call('POST','/auth/register',{store_name:name,name:'مالك',password:'owner-pass-1',accept_legal:true})).store_id;
 const S={active:await mk('مجوهرات النور'),grace:await mk('صاغة الموصل'),trial:await mk('ذهب الفرات'),susp:await mk('محل موقوف')};
 // لقطة قبل عشرة أيام والمتاجر الأربعة كلها في التجربة: مقام churn صفر لفترة تبدأ منها
 await Sn.takeDailySnapshots(db,now-10*DAY);
 const paid=(id,end,grace,extra='')=>db.prepare(`UPDATE subscriptions SET kind='paid',period='month',plan_id=?,price_snapshot='{"price_iqd":25000}',period_start=?,period_end=?,grace_ends_at=?${extra} WHERE store_id=?`).run(pro,now-20*DAY,end,grace,id);
 await paid(S.active,now+10*DAY,now+17*DAY);await paid(S.grace,now-2*DAY,now+5*DAY);await paid(S.susp,now+30*DAY,now+37*DAY,',suspended=1,suspended_at='+(now-DAY));
 await db.prepare("INSERT INTO subscription_events(store_id,t,type,actor,before,after) VALUES(?,?,'activated','system','{}','{}')").run(S.active,now-1000);
 await Sn.takeDailySnapshots(db,now);

 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),v=[],reqs=[];vc.on('jsdomError',e=>{if(!/navigation/i.test(e.message))console.error(e)});
  let watch;
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.fetch=(u,o)=>{reqs.push(String(u));return fetch(new URL(u,base+'/'),o)};
   w.sessionStorage.setItem('adm_token',seed.token);w.sessionStorage.setItem('adm_admin',JSON.stringify(seed.admin));
   watch=cspWatch(w,base,v)}});
  const w=dom.window,d=w.document,$=s=>d.querySelector(s),text=()=>d.body.textContent;
  const type=(s,val)=>{const el=$(s);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,val);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>{assert.ok(el,'no element to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=t=>[...d.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const submit=()=>click([...d.querySelectorAll('main form button[type=submit]')][0]);
  const csp=label=>{watch.scan();assert.deepEqual(v,[],'CSP ('+label+'): '+v.join(' | '))};
  const nav=()=>[...d.querySelectorAll('nav[aria-label="أقسام المنصة"] a')].map(a=>a.textContent);
  const stats=()=>[...d.querySelectorAll('main .rounded-\\[16px\\].border')].filter(x=>!x.querySelector('form,table,svg')&&x.tagName==='DIV').map(x=>[...x.querySelectorAll('p')].map(p=>p.textContent));
  const alert=()=>{const a=$('main [role=alert],main [role=status]');return a&&a.textContent};
  return {w,d,$,text,type,click,btn,submit,csp,nav,stats,alert,reqs}};
 const sessionOf=async(name,a)=>{const r=await call('POST','/admin/api/login',{name,password:'admin-pass-123',code:totp(a.totp_secret)});return {token:r.token,admin:r.admin}};
 const so=await sessionOf('owner1',owner),sf=await sessionOf('fin1',fin),ss=await sessionOf('sup1',sup);

 // 1) «اليوم» للمالك: القسم في القائمة، ويوم بغداد اليوم، والحالات الثماني وروابطها، والبطاقات كأرقام الخادم
 let s=await screen('/app/admin/analytics',so);
 assert.ok(await until(()=>s.$('nav[aria-label="حالات المتاجر في اللقطة"]')),'day loaded');
 assert.deepEqual(s.nav().slice(0,3),['الرئيسية','المشتركون','التحليلات']);
 assert.equal(s.$('nav[aria-label="أقسام المنصة"] a[aria-current]').textContent,'التحليلات');
 assert.equal(s.$('main h1').textContent,'التحليلات');
 assert.deepEqual([...s.d.querySelectorAll('[role=tab]')].map(t=>t.textContent+':'+t.getAttribute('aria-selected')),['اليوم:true','الفترة:false']);
 assert.equal(s.$('main h2').textContent,'لقطة يوم '+today,'the Baghdad day by default');
 const strip=()=>[...s.d.querySelectorAll('nav[aria-label="حالات المتاجر في اللقطة"] > *')].map(x=>x.children[0].textContent+':'+x.children[1].textContent);
 assert.deepEqual(strip(),['فعّال:1','تجربة:1','إلغاء مجدول:0','سماح:1','قراءة فقط:0','منتهي:0','موقوف:1','بلا اشتراك:0']);
 const links=[...s.d.querySelectorAll('nav[aria-label="حالات المتاجر في اللقطة"] a')].map(a=>a.getAttribute('href'));
 assert.equal(links.length,7,'«بلا اشتراك» is no link: the subscribers list has no such filter');
 assert.equal(links[3],'/app/admin/subs?status=grace');
 const dm=await Mt.dayMetrics(db,today);assert.deepEqual([dm.mrr,dm.arr,dm.atRisk,dm.paying,dm.stores],[50000,600000,25000,2,4],'the fixture');
 assert.deepEqual(s.stats().map(x=>x.slice(0,2)),[['الإيراد الشهري المتكرر (MRR)','50,000 د.ع'],['السنوي (ARR)','600,000 د.ع'],['معرّض للخسارة','25,000 د.ع'],['المتاجر المدفوعة','2 من 4']]);
 s.csp('day');
 // يوم بلا لقطة
 const noSnap=Sn.dayOf(now-5*DAY);s.type('#an_day',noSnap);s.submit();
 assert.ok(await until(()=>s.$('main h2').textContent==='لقطة يوم '+noSnap),'another day');
 assert.equal(s.alert(),'لا لقطة لهذا اليوم، فلا أرقام له.');assert.ok(!s.$('nav[aria-label="حالات المتاجر في اللقطة"]'),'no strip with no snapshot');
 assert.ok(s.reqs.some(u=>u.endsWith('/analytics/day?day='+noSnap)));
 // الحالة تفتح المشتركين مصفّين بها
 s.type('#an_day','');s.submit();assert.ok(await until(()=>s.$('nav[aria-label="حالات المتاجر في اللقطة"]')));
 s.click([...s.d.querySelectorAll('nav[aria-label="حالات المتاجر في اللقطة"] a')][3]);
 assert.ok(await until(()=>s.w.location.pathname==='/app/admin/subs'&&s.w.location.search==='?status=grace'),'grace opens the subscribers');
 assert.ok(await until(()=>s.d.querySelectorAll('section[aria-label="جدول المشتركين"] tbody tr').length===1),'one grace store');

 // 2) «الفترة»: آخر 30 يوماً افتراضاً، والتدفقات والقمع كأرقام الخادم
 s=await screen('/app/admin/analytics',so);assert.ok(await until(()=>s.$('main h2')));
 s.click(s.btn('الفترة'));assert.equal(s.w.location.search,'?tab=period');
 assert.ok(await until(()=>s.$('section[aria-label="التدفقات"]')),'period loaded');
 const from30=Sn.dayOf(now-29*DAY);
 assert.equal(s.$('main h2').textContent,'من '+from30+' إلى '+today,'the last 30 Baghdad days');
 const fl=await Mt.flowMetrics(db,from30,today);
 assert.deepEqual([fl.new,fl.activations,fl.suspended],[4,1,0],'the fixture');
 const flows=[...s.d.querySelectorAll('section[aria-label="التدفقات"] > div')].map(x=>[...x.querySelectorAll('p')].map(p=>p.textContent).join(':'));
 assert.deepEqual(flows,['متاجر جديدة:4','تفعيل (أول دفعة):1','انقطاع مدفوع (churn):0','إيقاف بيد المدير:0','عودة بعد انقطاع:0','ترقية:0','تخفيض مجدول طُبّق:0']);
 const card=k=>s.stats().find(x=>x[0]===k);
 assert.deepEqual(card('نسبة churn'),['نسبة churn','—','لا تُحسب: لا لقطة لأول يوم في الفترة.'],'no snapshot on the first day');
 assert.deepEqual(card('أثر الترقية والتخفيض في MRR'),['أثر الترقية والتخفيض في MRR','0 د.ع','كل الحركات لها لقطتان.']);
 assert.deepEqual(card('الدفعات المعتمدة'),['الدفعات المعتمدة','0 · 0 د.ع','الاستردادات: 0، بمبلغ 0 د.ع، — من المدفوع.']);
 const fu=await Mt.trialFunnel(db,from30,today,Date.now());assert.deepEqual([fu.started,fu.paid_in_trial,fu.never],[4,1,3],'the fixture');
 assert.ok(s.$('#an_fu').textContent.includes('4 بدأوا تجربة'));
 const alt=[...s.d.querySelectorAll('table[aria-label="بديل القمع"] tbody tr')].map(r=>[...r.cells].map(c=>c.textContent));
 assert.deepEqual(alt,[['دفع قبل نهاية التجربة','1','25.0%'],['دفع خلال 30 يوماً بعدها','0','0.0%'],['دفع بعد ذلك','0','0.0%'],['لم يدفع','3','75.0%']],'the alternative table');
 const svg=s.$('svg[aria-labelledby=an_fu]');assert.equal(svg.getAttribute('role'),'img');assert.equal(svg.querySelectorAll('g').length,4);
 const wOf=i=>Number(svg.querySelectorAll('g')[i].querySelectorAll('rect')[1].getAttribute('width'));
 assert.deepEqual([0,1,2,3].map(wOf),[90,0,0,270],'bar lengths of 360 by share');
 s.csp('period');
 // مقام churn صفر، ثم عدد
 const ten=Sn.dayOf(now-10*DAY);s.type('#an_from',ten);s.type('#an_to',today);s.submit();
 assert.ok(await until(()=>s.$('main h2').textContent==='من '+ten+' إلى '+today));
 assert.ok(await until(()=>card('نسبة churn')[2]==='لا تُحسب: لا متجر مدفوعاً في أول يوم.'),'a zero denominator');
 s.type('#an_from',today);s.submit();
 assert.ok(await until(()=>card('نسبة churn')&&card('نسبة churn')[2]==='من متجرين مدفوعين في أول يوم من الفترة.'),'two paying on the first day');
 assert.equal(card('نسبة churn')[1],'0.0%');
 // الرفض قبل أي طلب، برسالة الخادم
 const before=s.reqs.length;
 s.type('#an_from','2026-12-20');s.type('#an_to','2026-12-01');s.submit();
 assert.ok(await until(()=>s.alert()==='بداية الفترة بعد نهايتها'),'بداية الفترة بعد نهايتها');
 s.type('#an_from','2025-01-01');s.type('#an_to','2026-12-20');s.submit();
 assert.ok(await until(()=>s.alert()==='الفترة 366 يوماً على الأكثر'),'الفترة 366 يوماً على الأكثر');
 await wait(150);assert.equal(s.reqs.length,before,'no request for a refused period');
 assert.equal((await call('GET','/admin/api/analytics/flows?from=2025-01-01&to=2026-12-20',null,so.token)).message,'الفترة 366 يوماً على الأكثر','the same message from the server');
 s.csp('period refused');
 // ?tab=period يفتح التبويب مباشرة
 s=await screen('/app/admin/analytics?tab=period',sf);assert.ok(await until(()=>s.$('section[aria-label="التدفقات"]')),'finance: the period tab from ?tab=');

 // 3) الأدوار: المالية والدعم يريان القسم ويقرآنه
 for(const [who,ses] of [['finance',sf],['support',ss]]){
  s=await screen('/app/admin/analytics',ses);
  assert.ok(await until(()=>s.$('nav[aria-label="حالات المتاجر في اللقطة"]')),who+' reads the day');
  assert.ok(s.nav().includes('التحليلات'),who);s.csp(who);
 }
 srv.close();console.log('app-admin-analytics OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
