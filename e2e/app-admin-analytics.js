// P5-U.2 (docs/migration-plan.md «P5-U: PR plan»): قسم «التحليلات» في لوحة المنصة، في jsdom على الخادم الحقيقي بمتاجر حقيقية ولقطات حقيقية.
// يثبت: القسم في القائمة بعد «المشتركون» لأدوار المنصة الثلاثة، و?tab=، و«اليوم» (يوم بغداد افتراضاً، والحالات الثماني بأعدادها وروابطها إلى
// المشتركين، وMRR وARR و«معرّض للخسارة» والمدفوعون كأرقام الخادم، و«لا لقطة» ليوم بلا لقطة)، و«الفترة» (آخر 30 يوماً افتراضاً، والتدفقات
// ونسبة churn ومقامها في حالاته الثلاث: بلا لقطة، وصفر، وعدد، والدفعات والاستردادات، والقمع رسماً بجدوله البديل كأرقام الخادم، والفترة
// المرفوضة قبل أي طلب برسالة الخادم). ومنذ P5-U.3 «الاحتفاظ» (المجموعات كأرقام retention، و«لم يحن»، والشدّة مع النص، والأشهر المرفوضة قبل
// الطلب، وCSV) و«صحة المتاجر» (الأضعف أولاً كـ healthScores، والمكوّنات ورابط المشترك، وCSV) والأوزان في «الإعدادات» (المجموع، والرفض
// قبل الطلب، والحفظ للمالك وحده). ومنذ P5-U.4 «قوائم الإجراءات» (القوائم الخمس بعددها وصفوفها كـ actionLists، وروابط المشترك، و«عرض الكل»،
// وCSV لكل قائمة). ومنذ P5-U.5 «لقطات اليوم» و«تصحيح» للمالك وحده (السبب الإلزامي قبل الطلب، والإلغاء عند التأكيد بلا طلب، والمراجعة الجديدة
// في الخادم والتدقيق، وأثرها على البطاقات). ومراقب CSP (e2e/csp-watch.js) لا يلتقط شيئاً.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),A=require('../admin'),B=require('../billing');
const Sn=require('../lib/domain/snapshots.ts'),Mt=require('../lib/domain/metrics.ts'),Hm=require('../lib/domain/health.ts'),Ac=require('../lib/domain/actions.ts');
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
 // للاحتفاظ: أول دفعة لمتجر السماح قبل 65 يوماً، ولقطة بعد شهر منها وهو مدفوع
 const actDay=Sn.dayOf(now-65*DAY),m1Day=Mt.addMonthsDay(actDay,1);
 await db.prepare("INSERT INTO subscription_events(store_id,t,type,actor,before,after) VALUES(?,?,'activated','system','{}','{}')").run(S.grace,now-65*DAY);
 await db.prepare("UPDATE subscriptions SET period_start=? WHERE store_id=?").run(now-70*DAY,S.grace);
 await Sn.takeDailySnapshots(db,Mt.dayStart(m1Day)+12*3600e3);
 await db.prepare("UPDATE subscriptions SET period_start=? WHERE store_id=?").run(now-20*DAY,S.grace);

 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),v=[],reqs=[],blobs=[];vc.on('jsdomError',e=>{if(!/navigation/i.test(e.message))console.error(e)});
  let watch;
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.fetch=(u,o)=>{reqs.push(String(u));return fetch(new URL(u,base+'/'),o)};
   w.URL.createObjectURL=b=>{blobs.push(b);return 'blob:'+base+'/x'+blobs.length};w.URL.revokeObjectURL=()=>{};w.confirm=()=>w.__confirm!==false;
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
  return {w,d,$,text,type,click,btn,submit,csp,nav,stats,alert,reqs,blobs}};
 const sessionOf=async(name,a)=>{const r=await call('POST','/admin/api/login',{name,password:'admin-pass-123',code:totp(a.totp_secret)});return {token:r.token,admin:r.admin}};
 const so=await sessionOf('owner1',owner),sf=await sessionOf('fin1',fin),ss=await sessionOf('sup1',sup);

 // 1) «اليوم» للمالك: القسم في القائمة، ويوم بغداد اليوم، والحالات الثماني وروابطها، والبطاقات كأرقام الخادم
 let s=await screen('/app/admin/analytics',so);
 assert.ok(await until(()=>s.$('nav[aria-label="حالات المتاجر في اللقطة"]')),'day loaded');
 assert.deepEqual(s.nav().slice(0,3),['الرئيسية','المشتركون','التحليلات']);
 assert.equal(s.$('nav[aria-label="أقسام المنصة"] a[aria-current]').textContent,'التحليلات');
 assert.equal(s.$('main h1').textContent,'التحليلات');
 assert.deepEqual([...s.d.querySelectorAll('[role=tab]')].map(t=>t.textContent+':'+t.getAttribute('aria-selected')),['اليوم:true','الفترة:false','الاحتفاظ:false','صحة المتاجر:false','قوائم الإجراءات:false']);
 assert.equal(s.$('main h2').textContent,'لقطة يوم '+today,'the Baghdad day by default');
 const strip=()=>[...s.d.querySelectorAll('nav[aria-label="حالات المتاجر في اللقطة"] > *')].map(x=>x.children[0].textContent+':'+x.children[1].textContent);
 assert.deepEqual(strip(),['فعّال:1','تجربة:1','إلغاء مجدول:0','سماح:1','قراءة فقط:0','منتهي:0','موقوف:1','بلا اشتراك:0']);
 const tone=l=>[...s.d.querySelectorAll('nav[aria-label="حالات المتاجر في اللقطة"] > *')].find(x=>x.children[0].textContent===l).children[1].className;
 assert.ok(!/text-(bad|warn|ok)/.test(tone('منتهي'))&&!/text-(bad|warn|ok)/.test(tone('قراءة فقط'))&&!/text-(bad|warn|ok)/.test(tone('إلغاء مجدول')),'U5 m11: a zero has no warning colour');
 assert.ok(/text-warn/.test(tone('سماح'))&&/text-ok/.test(tone('فعّال')),'and a count above zero keeps its colour');
 const links=[...s.d.querySelectorAll('nav[aria-label="حالات المتاجر في اللقطة"] a')].map(a=>a.getAttribute('href'));
 assert.equal(links.length,7,'«بلا اشتراك» is no link: the subscribers list has no such filter');
 assert.equal(links[3],'/app/admin/subs?status=grace');
 const dm=await Mt.dayMetrics(db,today);assert.deepEqual([dm.mrr,dm.arr,dm.atRisk,dm.paying,dm.stores],[50000,600000,25000,2,4],'the fixture');
 assert.deepEqual(s.stats().map(x=>x.slice(0,2)),[['الإيراد الشهري المتكرر (MRR)','50,000 د.ع'],['السنوي (ARR)','600,000 د.ع'],['معرّض للخسارة','25,000 د.ع'],['المتاجر المدفوعة','2 من 4']]);
 s.csp('day');
 // لقطات اليوم و«تصحيح» للمالك
 assert.ok(await until(()=>s.d.querySelectorAll('table[aria-label="لقطات اليوم"] tbody tr').length===4),'the snapshots of the day');
 const snapRow=id=>[...s.d.querySelectorAll('table[aria-label="لقطات اليوم"] tbody tr')].find(r=>r.cells[0].textContent===id);
 assert.deepEqual([...snapRow(S.trial).cells].slice(0,7).map(c=>c.textContent),[S.trial,'1','تجربة','trial','0','1','1']);
 assert.equal(snapRow(S.trial).querySelector('a').getAttribute('href'),'/app/admin/subs?id='+S.trial);
 s.click([...snapRow(S.trial).querySelectorAll('button')].find(b=>b.textContent==='تصحيح'));
 assert.ok(await until(()=>s.$('form[aria-label="تصحيح لقطة '+S.trial+'"]')),'the correction form');
 assert.equal(s.$('#sc_users').value,'1');assert.equal(s.$('#sc_status').value,'trial');
 const posts=()=>s.reqs.filter(u=>u.endsWith('/admin/api/snapshots/correct')).length;
 const cform=()=>s.$('form[aria-label="تصحيح لقطة '+S.trial+'"]');
 s.click([...cform().querySelectorAll('button')].find(b=>b.textContent==='حفظ التصحيح'));
 assert.ok(await until(()=>cform().textContent.includes('لم يتغيّر شيء')),'nothing changed');
 s.type('#sc_users','7');s.type('#sc_mrr_iqd','1000');s.click([...cform().querySelectorAll('button')].find(b=>b.textContent==='حفظ التصحيح'));
 assert.ok(await until(()=>cform().textContent.includes('سبب التصحيح: من 1 إلى 500 حرف، سطر واحد')),'the reason is required');
 s.type('#sc_users','1.5');s.type('#sc_reason','خطأ في العدّ');s.click([...cform().querySelectorAll('button')].find(b=>b.textContent==='حفظ التصحيح'));
 assert.ok(await until(()=>cform().textContent.includes('عدد صحيح غير سالب: users')),'no rounding');
 s.type('#sc_users','7');s.w.__confirm=false;s.click([...cform().querySelectorAll('button')].find(b=>b.textContent==='حفظ التصحيح'));
 await wait(150);assert.equal(posts(),0,'refused or cancelled: no request');assert.ok(cform(),'the form stays');
 s.w.__confirm=true;s.click([...cform().querySelectorAll('button')].find(b=>b.textContent==='حفظ التصحيح'));
 assert.ok(await until(()=>s.$('section[aria-labelledby=sn_h]').textContent.includes('صُحّحت لقطة '+S.trial+': المراجعة 2.')),'corrected');
 assert.equal(posts(),1);assert.ok(!cform(),'the form closes');
 assert.ok(await until(()=>snapRow(S.trial)&&snapRow(S.trial).cells[1].textContent==='2'&&snapRow(S.trial).cells[6].textContent==='7'),'the new revision in the table');
 const after=(await Sn.snapshotsFor(db,today)).find(r=>r.store_id===S.trial);assert.deepEqual([after.rev,after.users,after.mrr_iqd,after.reason],[2,7,1000,'خطأ في العدّ'],'the server wrote a new revision');
 const au=await db.prepare("SELECT action,store_id,target,reason FROM platform_audit WHERE action='snapshot.correct'").all();assert.deepEqual(au.map(x=>({...x})),[{action:'snapshot.correct',store_id:S.trial,target:today+':2',reason:'خطأ في العدّ'}]);
 assert.ok(await until(()=>s.stats()[0]&&s.stats()[0][1]==='51,000 د.ع'),'the day cards read again');
 s.csp('correct');
 // المالية والدعم: الجدول بلا «تصحيح»
 for(const ses of [sf,ss]){const t=await screen('/app/admin/analytics',ses);assert.ok(await until(()=>t.d.querySelectorAll('table[aria-label="لقطات اليوم"] tbody tr').length===4));assert.ok(!t.btn('تصحيح'),'no correction');t.csp('snapshots ro')}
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
 assert.ok(await until(()=>s.$('#an_from-note')?.textContent==='20/12/2026'&&s.$('#an_to-note')?.textContent==='01/12/2026'),'U5 m12: the chosen days in the Iraqi order under the fields');
 assert.equal(s.$('#an_from').getAttribute('lang'),'en-GB','and the field asks for day/month/year');
 s.type('#an_from','2025-01-01');s.type('#an_to','2026-12-20');s.submit();
 assert.ok(await until(()=>s.alert()==='الفترة 366 يوماً على الأكثر'),'الفترة 366 يوماً على الأكثر');
 await wait(150);assert.equal(s.reqs.length,before,'no request for a refused period');
 assert.equal((await call('GET','/admin/api/analytics/flows?from=2025-01-01&to=2026-12-20',null,so.token)).message,'الفترة 366 يوماً على الأكثر','the same message from the server');
 s.csp('period refused');
 // ?tab=period يفتح التبويب مباشرة
 s=await screen('/app/admin/analytics?tab=period',sf);assert.ok(await until(()=>s.$('section[aria-label="التدفقات"]')),'finance: the period tab from ?tab=');

 // 3) «الاحتفاظ»: المجموعات كأرقام الخادم، و«لم يحن»، والشدّة مع النص
 s=await screen('/app/admin/analytics?tab=retention',so);
 assert.ok(await until(()=>s.$('table[aria-label="جدول الاحتفاظ"]')),'retention loaded');
 const mTo=today.slice(0,7),mFrom=Mt.addMonthsDay(mTo+'-01',-11).slice(0,7);
 assert.equal(s.$('main h2').textContent,'من '+mFrom+' إلى '+mTo,'the last 12 months');
 const co=await Mt.retention(db,mFrom,mTo,Date.now());
 const cell=x=>!x?'لم يحن':(x.rate===null?'—':(Math.floor(x.rate/10)+'.'+x.rate%10+'%'))+x.retained+' من '+x.due;
 const ret=[...s.d.querySelectorAll('table[aria-label="جدول الاحتفاظ"] tbody tr')].map(r=>[...r.cells].map(c=>c.textContent));
 assert.deepEqual(ret,co.map(c=>[c.month,String(c.size),cell(c.m1),cell(c.m3),cell(c.m6)]),'the cohorts as the server');
 const g=co.find(c=>c.month===actDay.slice(0,7));assert.ok(g&&g.m1&&g.m1.retained===1&&g.m1.due===1,'the fixture: one retained after a month');
 assert.ok(ret.some(r=>r.includes('100.0%1 من 1')),'100% shown with its count');
 const shaded=[...s.d.querySelectorAll('table[aria-label="جدول الاحتفاظ"] td')].find(td=>td.textContent==='100.0%1 من 1');assert.match(shaded.className,/bg-gold\/65/,'the darkest shade, with its text');
 s.click(s.btn('تصدير CSV'));assert.ok(await until(()=>s.blobs.length===1),'CSV downloaded');
 const rc=Buffer.from(await s.blobs[0].arrayBuffer()).toString('utf8');assert.ok(rc.startsWith('\ufeffmonth,size,m1_due'),'the server file as it is');
 const rb=s.reqs.length;s.type('#an_mf','2026-12');s.type('#an_mt','2026-01');s.submit();
 assert.ok(await until(()=>s.alert()==='الأشهر بصيغة YYYY-MM، والبداية قبل النهاية'),'months refused before the request');
 await wait(150);assert.equal(s.reqs.length,rb,'no request');s.csp('retention');

 // 4) «صحة المتاجر»: الأضعف أولاً، والمكوّنات ورابط المشترك
 s=await screen('/app/admin/analytics?tab=health',so);
 assert.ok(await until(()=>s.$('table[aria-label="جدول صحة المتاجر"] tbody tr')),'health loaded');
 const hs=(await Hm.healthScores(db,Date.now())).sort((a,b)=>a.score-b.score||(a.store_id<b.store_id?-1:1));
 const hrows=()=>[...s.d.querySelectorAll('table[aria-label="جدول صحة المتاجر"] > tbody > tr')].filter(r=>r.cells.length===6).map(r=>[r.cells[0].textContent,r.cells[3].textContent]);
 assert.deepEqual(hrows(),hs.map(x=>[x.name,String(x.score)]),'weakest first, the server scores');
 assert.ok(s.text().includes('الأوزان الحالية: آخر دخول 20 · آخر نشاط 20 · الفواتير في 30 يوماً 25 · نشاط المخزون في 30 يوماً 10 · تعارضات المزامنة المفتوحة 10 · الدفع 15'));
 assert.ok([...s.d.querySelectorAll('main a')].some(a=>a.textContent==='تعديل الأوزان في الإعدادات'&&a.getAttribute('href')==='/app/admin/settings'),'the owner: a link to the weights');
 s.click(s.$('table[aria-label="جدول صحة المتاجر"] tbody button'));
 assert.ok(await until(()=>s.$('table[aria-label^="مكوّنات درجة"]')),'the components open');
 const comp=[...s.$('table[aria-label^="مكوّنات درجة"]').querySelectorAll(':scope > tbody > tr')].map(r=>[...r.cells].map(c=>c.textContent));
 assert.deepEqual(comp.map(r=>[r[0],r[2],r[3],r[4]]),hs[0].components.map(c=>[{login:'آخر دخول',activity:'آخر نشاط',invoices:'الفواتير في 30 يوماً',inventory:'نشاط المخزون في 30 يوماً',sync:'تعارضات المزامنة المفتوحة',payment:'الدفع'}[c.key],String(c.score),String(c.weight),String(c.points)]),'the six components');
 assert.equal([...s.d.querySelectorAll('main a')].find(a=>a.textContent==='فتح المشترك').getAttribute('href'),'/app/admin/subs?id='+hs[0].store_id);
 s.click(s.btn('تصدير CSV'));assert.ok(await until(()=>s.blobs.length===1));assert.ok(Buffer.from(await s.blobs[0].arrayBuffer()).toString('utf8').startsWith('\ufeffstore_id,name,plan,status,score'));
 s.csp('health');
 s=await screen('/app/admin/analytics?tab=health',ss);assert.ok(await until(()=>s.$('table[aria-label="جدول صحة المتاجر"] tbody tr')),'support reads health');
 assert.ok(![...s.d.querySelectorAll('main a')].some(a=>a.textContent==='تعديل الأوزان في الإعدادات'),'support: no link to edit');

 // 5) الأوزان في «الإعدادات»: المجموع، والرفض قبل الطلب، والحفظ للمالك وحده
 s=await screen('/app/admin/settings',so);assert.ok(await until(()=>s.$('#hw_login')),'the weights section');
 const sumText=()=>s.$('section[aria-labelledby=hw_h] [aria-live]').textContent;
 assert.equal(sumText(),'المجموع: 100 من 100');
 s.type('#hw_login','30');assert.ok(await until(()=>sumText()==='المجموع: 110 من 100'));
 const wb=s.reqs.filter(u=>u.endsWith('/admin/api/settings')).length;
 s.click(s.btn('حفظ الأوزان'));assert.ok(await until(()=>s.$('section[aria-labelledby=hw_h]').textContent.includes('مجموع الأوزان 110، ويجب أن يكون 100')),'refused before the request');
 s.type('#hw_login','1.5');s.click(s.btn('حفظ الأوزان'));assert.ok(await until(()=>s.$('section[aria-labelledby=hw_h]').textContent.includes('كل وزن عدد صحيح من 0 إلى 100')));
 assert.equal(s.reqs.filter(u=>u.endsWith('/admin/api/settings')).length,wb,'no POST for refused weights');
 s.type('#hw_login','10');s.type('#hw_payment','25');assert.ok(await until(()=>sumText()==='المجموع: 100 من 100'));
 s.click(s.btn('حفظ الأوزان'));assert.ok(await until(()=>s.$('section[aria-labelledby=hw_h]').textContent.includes('تم حفظ الأوزان')),'saved');
 assert.deepEqual((await B.getSettings(db)).health_weights,{login:10,activity:20,invoices:25,inventory:10,sync:10,payment:25},'the server has them');
 s.csp('weights');
 s=await screen('/app/admin/analytics?tab=health',so);assert.ok(await until(()=>s.text().includes('الأوزان الحالية: آخر دخول 10 ·')),'the health tab shows the new weights');
 s=await screen('/app/admin/settings',sf);assert.ok(await until(()=>s.$('#hw_login')));
 assert.ok(s.$('#hw_login').disabled,'finance: read only');assert.ok(!s.btn('حفظ الأوزان'),'finance: no save');

 // 6) «قوائم الإجراءات»: تجربة تنتهي خلال يومين، وستة طلبات دفع لم تُدفع، ومتجر السماح
 await db.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(now+2*DAY,S.trial);
 for(let i=0;i<6;i++)await db.prepare("INSERT INTO payment_orders(id,store_id,kind,plan_id,period,amount_iqd,price_snapshot,status,created_at,expires_at) VALUES(?,?,'renew',?,'month',25000,'{}','pending',?,?)").run('po-'+i,S.active,pro,now-(10-i)*60e3,now+DAY);
 s=await screen('/app/admin/analytics?tab=actions',so);
 assert.ok(await until(()=>s.$('section[aria-labelledby=al_unpaid_orders] li')),'actions loaded');
 const L=await Ac.actionLists(db,Date.now());
 assert.deepEqual([L.at_risk.length,L.ending_trials.length,L.grace.length,L.unpaid_orders.length],[1,1,1,6],'the fixture');
 const titles=[...s.d.querySelectorAll('section[aria-label="قوائم الإجراءات"] h2')].map(h=>h.textContent);
 assert.deepEqual(titles,Ac.LISTS.map(k=>({at_risk:'مدفوع معرّض للخطر',ending_trials:'تجارب تنتهي خلال 3 أيام',grace:'في مهلة السماح',upgrade:'مرشّحو الترقية',unpaid_orders:'طلبات دفع لم تُدفع'})[k]+' ('+L[k].length+')'));
 const items=k=>[...s.d.querySelectorAll('section[aria-labelledby=al_'+k+'] li')].map(li=>[li.querySelector('a').textContent,li.querySelector('a').getAttribute('href')]);
 for(const k of ['at_risk','ending_trials','grace'])assert.deepEqual(items(k),L[k].map(r=>[r.name,'/app/admin/subs?id='+r.store_id]),k);
 assert.ok(s.$('section[aria-labelledby=al_at_risk] li p').textContent.startsWith('في مهلة السماح · الدرجة '),'the grace reason');
 assert.ok(s.$('section[aria-labelledby=al_grace] li p').textContent.endsWith(' · بلا طلب دفع'),'the grace store has no open order');
 assert.ok(s.$('section[aria-labelledby=al_upgrade]').textContent.includes('لا شيء'),'no upgrade candidate');
 assert.equal(items('unpaid_orders').length,5,'the first five');assert.ok(s.$('section[aria-labelledby=al_unpaid_orders] li p').textContent.startsWith('تجديد · 25,000 د.ع · منذ '),'the order line');
 s.click([...s.$('section[aria-labelledby=al_unpaid_orders]').querySelectorAll('button')].find(b=>b.textContent==='عرض الكل (6)'));
 assert.ok(await until(()=>items('unpaid_orders').length===6),'all six');
 assert.ok(!s.text().includes('يُعرض أول 200'),'under the server cap: no cap note');
 s.click([...s.$('section[aria-labelledby=al_grace]').querySelectorAll('button')].find(b=>b.textContent==='تصدير CSV'));
 assert.ok(await until(()=>s.blobs.length===1));assert.ok(Buffer.from(await s.blobs[0].arrayBuffer()).toString('utf8').startsWith('\ufeffstore_id,name,plan_code,status,access_ends_at'),'the grace CSV');
 assert.ok(s.reqs.some(u=>u.endsWith('/analytics/actions.csv?list=grace')));
 s.click(s.$('section[aria-labelledby=al_grace] li a'));assert.ok(await until(()=>s.w.location.pathname==='/app/admin/subs'&&s.w.location.search==='?id='+S.grace),'the row opens the subscriber');
 s.csp('actions');

 // 7) الأدوار: المالية والدعم يريان القسم ويقرآنه
 for(const [who,ses] of [['finance',sf],['support',ss]]){
  s=await screen('/app/admin/analytics',ses);
  assert.ok(await until(()=>s.$('nav[aria-label="حالات المتاجر في اللقطة"]')),who+' reads the day');
  assert.ok(s.nav().includes('التحليلات'),who);s.csp(who);
 }
 srv.close();console.log('app-admin-analytics OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
