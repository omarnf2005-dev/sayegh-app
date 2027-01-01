// M3.8.2 (خطة M3.8): الرئيسية والمشتركون في لوحة مالك المنصة الجديدة، في jsdom على الخادم الحقيقي بمتاجر حقيقية بكل حالة اشتراك.
// يثبت: شريط الحالات بعدد كل حالة و«إلغاء مجدول» حين يوجد، وطوابير القرار (الإيصالات والاسترداد للمالك والمالية وحدهما، و«ينتهي خلال
// 7 أيام» وحدّ الخادم 20 يُقال على الشاشة)، والقوائم الثلاث وروابطها، والمشتركين: الجدول بأعمدة القديمة، والتصفية بالشريط والبحث
// و?status= و?expiring= (ونص التجارب)، والصفحات، و«تصدير CSV»، والتفاصيل من ?id= والجدول: عدّادات الاستخدام وحدها، والتمديد (السبب
// والكسر يُرفضان قبل الطلب، وحدّ الدعم من الخادم)، ومدة التجربة وتغيير الباقة والإيقاف بتأكيد، والوسوم، والخط الزمني، والأدوار، و«إغلاق»
// وEscape. ومراقب CSP (e2e/csp-watch.js) لا يلتقط شيئاً في أي حالة.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),A=require('../admin'),B=require('../billing');
const {cspWatch}=require('./csp-watch.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e'),DAY=864e5;
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const owner=await A.createAdmin(db,{name:'owner1',password:'admin-pass-123',role:'owner'}),fin=await A.createAdmin(db,{name:'fin1',password:'admin-pass-123',role:'finance'}),sup=await A.createAdmin(db,{name:'sup1',password:'admin-pass-123',role:'support'});
 const now=Date.now(),pro=(await B.getPlanByCode(db,'pro')).id,basic=(await B.getPlanByCode(db,'basic')).id;
 const mk=async(name)=>(await call('POST','/auth/register',{store_name:name,name:'مالك',password:'owner-pass-1',accept_legal:true})).store_id;
 const paid=(id,end,grace,extra='')=>db.prepare(`UPDATE subscriptions SET kind='paid',period='month',plan_id=?,period_start=?,period_end=?,grace_ends_at=?${extra} WHERE store_id=?`).run(pro,now-20*DAY,end,grace,id);
 const S={};
 S.active=await mk('مجوهرات النور');await paid(S.active,now+3*DAY+3600e3,now+10*DAY);
 S.trial=await mk('ذهب الفرات');await db.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(now+5*DAY,S.trial);
 S.grace=await mk('صاغة الموصل');await paid(S.grace,now-2*DAY,now+5*DAY);
 S.readonly=await mk('مجوهرات دجلة');await paid(S.readonly,now-10*DAY,now-3*DAY);
 S.expired=await mk('ذهب قديم');await paid(S.expired,now-400*DAY,now-393*DAY);
 S.susp=await mk('محل موقوف');await paid(S.susp,now+30*DAY,now+37*DAY,',suspended=1,suspended_at='+(now-DAY));
 S.cancel=await mk('ذهب أربيل');await paid(S.cancel,now+20*DAY,now+27*DAY,",cancel_at_period_end=1,cancel_reason='price'");
 await db.prepare("INSERT INTO store_meta(store_id,tags,notes,governorate) VALUES(?,?,?,?)").run(S.active,JSON.stringify(['vip']),'ملاحظة قديمة','بغداد');

 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const pages=[];
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),v=[],blobs=[];vc.on('jsdomError',e=>{if(!/navigation/i.test(e.message))console.error(e)});
  let watch;
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.fetch=(u,o)=>fetch(new URL(u,base+'/'),o);w.confirm=()=>w.__confirm!==false;
   w.URL.createObjectURL=b=>{blobs.push(b);return 'blob:'+base+'/x'+blobs.length};w.URL.revokeObjectURL=()=>{};
   w.sessionStorage.setItem('adm_token',seed.token);w.sessionStorage.setItem('adm_admin',JSON.stringify(seed.admin));
   watch=cspWatch(w,base,v)}});
  pages.push(dom);
  const w=dom.window,d=w.document,$=s=>d.querySelector(s),text=()=>d.body.textContent;
  const type=(s,val)=>{const el=$(s);const proto=el.tagName==='TEXTAREA'?w.HTMLTextAreaElement.prototype:el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,val);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>{assert.ok(el,'no element to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const csp=label=>{watch.scan();assert.deepEqual(v,[],'CSP ('+label+'): '+v.join(' | '))};
  const strip=()=>[...d.querySelectorAll('nav[aria-label="حالات الاشتراك"] > *')].map(x=>x.children[0].textContent+':'+x.children[1].textContent);
  const queue=()=>[...d.querySelectorAll('main section[aria-label]')].filter(x=>x.querySelector('button')&&!x.closest('[role=dialog]')).map(x=>x.querySelector('b').textContent+' | '+x.querySelector('p').textContent+' | '+x.querySelector('button').textContent);
  const rows=()=>[...d.querySelectorAll('section[aria-label="جدول المشتركين"] tbody tr')].map(r=>[...r.cells].map(c=>c.textContent));
  const dlg=()=>$('[role=dialog]');
  const msg=()=>{const a=dlg()&&dlg().querySelector('[role=alert],[role=status]');return a&&a.textContent};
  return {dom,w,d,$,text,type,click,btn,csp,strip,queue,rows,dlg,msg,blobs}};
 const sessionOf=async(name,a)=>{const r=await call('POST','/admin/api/login',{name,password:'admin-pass-123',code:totp(a.totp_secret)});return {token:r.token,admin:r.admin}};
 const so=await sessionOf('owner1',owner),sf=await sessionOf('fin1',fin),ss=await sessionOf('sup1',sup);

 // 1) الرئيسية للمالك: الشريط والطوابير والقوائم الثلاث
 let s=await screen('/app/admin',so);
 assert.ok(await until(()=>s.$('nav[aria-label="حالات الاشتراك"]')),'home loaded');
 assert.equal(s.$('main h1').textContent,'الرئيسية');assert.ok(s.text().includes('7 متجراً'));
 assert.deepEqual(s.strip(),['الكل:7','فعّال:1','تجربة:1','سماح:1','قراءة فقط:1','منتهي:1','موقوف:1','إلغاء مجدول:1']);
 assert.equal(s.$('nav[aria-label="حالات الاشتراك"] a').getAttribute('href'),'/app/admin/subs','الكل');
 assert.equal([...s.d.querySelectorAll('nav[aria-label="حالات الاشتراك"] a')][3].getAttribute('href'),'/app/admin/subs?status=grace');
 assert.deepEqual(s.queue(),['لا إيصالات دفع | بانتظار المراجعة | مراجعة','لا طلبات استرداد | جديدة | فتح','اشتراكان | تنتهي خلال 7 أيام | عرض']);
 const list=id=>[...s.d.querySelectorAll('section[aria-labelledby='+id+'] tbody tr')].map(r=>[...r.cells].map(c=>c.textContent));
 assert.equal(list('h_exp').length,2,'the active and the grace');assert.deepEqual(list('h_exp')[0].slice(0,4),['مجوهرات النور','الاحترافية','فعّال','4 يوم']);assert.deepEqual(list('h_exp')[1].slice(0,4),['صاغة الموصل','الاحترافية','سماح','5 يوم']);
 assert.equal(s.$('section[aria-labelledby=h_exp] a').getAttribute('href'),'/app/admin/subs?id='+S.active);
 assert.deepEqual(list('h_trial'),[],'no trial ends within 3 days');assert.ok(s.$('section[aria-labelledby=h_trial]').textContent.includes('لا شيء'));
 assert.deepEqual(list('h_lapsed').map(r=>r[0]).sort(),['صاغة الموصل','مجوهرات دجلة'].sort(),'grace and readonly within 7 days');
 assert.ok(!s.text().includes('يُعرض أول 20 فقط.'),'under the cap: no cap note');
 s.csp('home');
 s.click(s.btn('عرض'));assert.ok(await until(()=>s.w.location.pathname==='/app/admin/subs'&&s.w.location.search==='?expiring=7'),'the expiring queue opens the subscribers');
 // المالية: الطوابير نفسها، والدعم بلا الإيصالات والاسترداد
 s=await screen('/app/admin',sf);assert.ok(await until(()=>s.queue().length===3),'finance: three queues');
 s=await screen('/app/admin',ss);assert.ok(await until(()=>s.queue().length===1),'support: the expiring queue alone');assert.ok(s.queue()[0].startsWith('اشتراكان'));s.csp('support home');

 // 2) المشتركون: الجدول والتصفية
 s=await screen('/app/admin/subs',so);
 assert.ok(await until(()=>s.rows().length===7),'seven rows');
 assert.deepEqual([...s.d.querySelectorAll('section[aria-label="جدول المشتركين"] thead th')].map(t=>t.textContent),['المحل','الباقة','الحالة','المتبقي','الفروع','المستخدمون','فواتير 30 يوماً','آخر نشاط','المحافظة']);
 const nur=s.rows().find(r=>r[0]==='مجوهرات النور');assert.deepEqual([nur[1],nur[2],nur[3],nur[4],nur[5],nur[6],nur[8]],['الاحترافية','فعّال','4 يوم','1','1','0','بغداد']);
 assert.equal(s.rows()[0][0],'ذهب أربيل','sorted newest first');assert.equal(s.$('nav[aria-label="حالات الاشتراك"] button[aria-pressed=true]').textContent,'الكل7');
 // الشريط يصفّي
 s.click([...s.d.querySelectorAll('nav[aria-label="حالات الاشتراك"] button')].find(b=>b.textContent.startsWith('سماح')));
 assert.ok(await until(()=>s.rows().length===1&&s.rows()[0][0]==='صاغة الموصل'),'the strip filters');
 assert.equal(s.$('nav[aria-label="حالات الاشتراك"] button[aria-pressed=true]').textContent,'سماح1');assert.equal(s.$('#fs').value,'grace','and the status field follows');
 // البحث (الاسم وبداية الرمز) والترتيب
 s.type('#fs','');s.type('#fq','  النور ');s.click(s.btn('تطبيق'));assert.ok(await until(()=>s.rows().length===1&&s.rows()[0][0]==='مجوهرات النور'),'search by name');
 s.type('#fq',S.trial.slice(0,6));s.click(s.btn('تطبيق'));assert.ok(await until(()=>s.rows().length===1&&s.rows()[0][0]==='ذهب الفرات'),'search by the start of the code');
 s.type('#fq','');s.type('#fo','name');s.click(s.btn('تطبيق'));assert.ok(await until(()=>s.rows().length===7&&s.rows()[0][0]==='ذهب أربيل'&&s.rows()[6][0]==='محل موقوف'),'sorted by name');
 s.type('#fq','لا يوجد');s.click(s.btn('تطبيق'));assert.ok(await until(()=>s.rows().length===1&&s.rows()[0][0]==='لا نتائج'),'no results');
 // «تصدير CSV»: ملف الخادم بالتصفية بلا الصفحة
 s.type('#fq','');s.type('#fs','trial');s.click(s.btn('تطبيق'));await until(()=>s.rows().length===1);
 s.click(s.btn('تصدير CSV'));assert.ok(await until(()=>s.blobs.length===1),'a CSV file');
 const csv=await s.blobs[0].text();assert.ok(csv.startsWith('store_id,name,plan,status'),'the server CSV');assert.equal(csv.trim().split('\n').length,2,'filtered: one store');assert.ok(csv.includes('ذهب الفرات'));
 s.csp('subscribers');
 // ?status= و?expiring= تبدأ بها التصفية، ونص التجارب
 s=await screen('/app/admin/subs?status=expired',so);assert.ok(await until(()=>s.rows().length===1&&s.rows()[0][0]==='ذهب قديم'),'?status=');
 {const tag=[...s.d.querySelectorAll('main tbody td span')].find(x=>x.textContent==='منتهي');assert.ok(tag,'the expired tag');const c=tag.className.split(' ');
  assert.ok(c.includes('inline-block')&&c.includes('leading-5')&&c.includes('whitespace-nowrap')&&!c.includes('inline-flex'),'a block with its own line height, so «منتهي» stays inside its border: '+tag.className)}
 s=await screen('/app/admin/subs?expiring=7',so);assert.ok(await until(()=>s.rows().length===3),'?expiring=7: the active, the grace and the trial within 7 days');
 assert.deepEqual(s.rows().map(r=>r[0]).sort(),['صاغة الموصل','مجوهرات النور','ذهب الفرات'].sort());
 assert.ok(s.text().includes('«ينتهي خلال» يشمل التجارب والاشتراكات المدفوعة.'));
 s=await screen('/app/admin/subs?status=nonsense',so);assert.ok(await until(()=>s.rows().length===7),'an unknown status is ignored');

 // 3) التفاصيل من ?id=: عدّادات الاستخدام وحدها، والتمديد بفحوصه
 s=await screen('/app/admin/subs?id='+S.active,so);
 assert.ok(await until(()=>s.dlg()&&s.$('#sp_t').textContent==='مجوهرات النور'),'?id= opens the details');
 assert.ok(s.dlg().textContent.includes('لا أرقام مالية ولا بيانات زبائن'));assert.ok(s.dlg().textContent.includes('يوم متبقٍ'));
 assert.ok(await until(()=>s.$('#mg').value==='بغداد'),'the meta is filled');assert.equal(s.$('#mt').value,'vip');assert.equal(s.$('#mn').value,'ملاحظة قديمة');
 const end0=(await db.prepare('SELECT period_end FROM subscriptions WHERE store_id=?').get(S.active)).period_end;
 s.type('#xd','5');s.click(s.btn('تمديد'));assert.ok(await until(()=>s.msg()==='السبب إلزامي'),'the reason first');
 s.type('#xr','تعويض عن عطل');s.type('#xd','1.5');s.click(s.btn('تمديد'));assert.ok(await until(()=>s.msg()==='أيام التمديد عدد صحيح من 1 فأكثر'),'no fraction');
 s.type('#xr','ab');s.type('#xd','5');s.click(s.btn('تمديد'));assert.ok(await until(()=>s.msg()==='السبب إلزامي (3 أحرف على الأقل)'),'the server message');
 assert.equal((await db.prepare('SELECT period_end FROM subscriptions WHERE store_id=?').get(S.active)).period_end,end0,'nothing changed yet');
 s.type('#xr','تعويض عن عطل');s.click(s.btn('تمديد'));assert.ok(await until(()=>s.msg()==='تم التمديد'),'extended');
 assert.equal((await db.prepare('SELECT period_end FROM subscriptions WHERE store_id=?').get(S.active)).period_end,end0+5*DAY,'five days');
 assert.ok(await until(()=>s.dlg().textContent.includes('تعويض عن عطل')),'the timeline shows it');
 // تغيير الباقة والوسوم
 s.type('#or','');s.type('#pp',basic);s.click(s.btn('تغيير الباقة'));assert.ok(await until(()=>s.msg()==='السبب إلزامي'));
 s.type('#or','طلب المالك');s.click(s.btn('تغيير الباقة'));assert.ok(await until(()=>s.msg()==='تم تغيير الباقة'),'plan changed');
 assert.equal((await db.prepare('SELECT plan_id FROM subscriptions WHERE store_id=?').get(S.active)).plan_id,basic);
 s.type('#mt','ذهب، vip ,  ');s.type('#mg','البصرة');s.type('#mn','جديد');s.click(s.btn('حفظ'));assert.ok(await until(()=>s.msg()==='تم الحفظ'));
 const meta=await db.prepare('SELECT tags,notes,governorate FROM store_meta WHERE store_id=?').get(S.active);assert.deepEqual([JSON.parse(meta.tags),meta.notes,meta.governorate],[['ذهب','vip'],'جديد','البصرة']);
 assert.ok(s.btn('حفظ مدة التجربة').disabled,'trial days only for a trial');
 // الإيقاف بتأكيد: رفض التأكيد لا يرسل، والقبول يوقف
 s.w.__confirm=false;s.click(s.btn('إيقاف الاشتراك'));await wait(300);assert.equal((await db.prepare('SELECT suspended FROM subscriptions WHERE store_id=?').get(S.active)).suspended,0,'declined: nothing');
 s.w.__confirm=true;s.click(s.btn('إيقاف الاشتراك'));assert.ok(await until(()=>s.msg()==='تم الإيقاف'&&s.btn('إعادة التفعيل')),'suspended');
 assert.equal((await db.prepare('SELECT suspended FROM subscriptions WHERE store_id=?').get(S.active)).suspended,1);
 s.click(s.btn('إعادة التفعيل'));assert.ok(await until(()=>s.msg()==='أُعيد التفعيل'),'unsuspended');
 assert.ok(await until(()=>s.rows().find(r=>r[0]==='مجوهرات النور')&&s.rows().find(r=>r[0]==='مجوهرات النور')[1]==='الأساسية'),'the table is read again');
 s.csp('details');
 // «إغلاق» وEscape
 s.click(s.btn('إغلاق'));assert.ok(await until(()=>!s.dlg()),'closed');
 s.click([...s.d.querySelectorAll('section[aria-label="جدول المشتركين"] button')].find(b=>b.textContent==='ذهب الفرات'));
 assert.ok(await until(()=>s.dlg()&&s.$('#sp_t').textContent==='ذهب الفرات'),'a row opens the details');
 s.type('#td','20');s.type('#or','تمديد التجربة');s.click(s.btn('حفظ مدة التجربة'));assert.ok(await until(()=>s.msg()==='تم حفظ مدة التجربة'),'trial days');
 const tr=await db.prepare('SELECT started_at,trial_ends_at FROM subscriptions WHERE store_id=?').get(S.trial);assert.equal(tr.trial_ends_at-tr.started_at,20*DAY,'twenty days from the start');
 s.d.dispatchEvent(new s.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));s.w.dispatchEvent(new s.w.KeyboardEvent('keydown',{key:'Escape'}));
 assert.ok(await until(()=>!s.dlg()),'Escape closes');s.csp('closed');

 // 4) الأدوار في التفاصيل: الدعم حتى 30 يوماً (من الخادم) وبلا إجراءات المالك، والمالية تقرأ وحدها
 s=await screen('/app/admin/subs?id='+S.grace,ss);
 assert.ok(await until(()=>s.dlg()&&s.$('#xd')),'support: extend');assert.ok(s.dlg().textContent.includes('(الدعم: حتى 30 يوماً)'));
 assert.equal(s.btn('تغيير الباقة'),undefined,'no owner actions');assert.ok(s.$('#mg'),'notes and tags');
 s.type('#xd','45');s.type('#xr','طلب دعم');s.click(s.btn('تمديد'));assert.ok(await until(()=>s.msg()==='صلاحية الدعم: تمديد حتى 30 يوماً فقط'),'the support limit from the server');
 s.type('#xd','10');s.click(s.btn('تمديد'));assert.ok(await until(()=>s.msg()==='تم التمديد'),'support extends 10 days');s.csp('support details');
 s=await screen('/app/admin/subs?id='+S.grace,sf);
 assert.ok(await until(()=>s.dlg()&&s.dlg().textContent.includes('الخط الزمني')),'finance: the details');
 assert.equal(s.$('#xd'),null);assert.equal(s.$('#mg'),null);assert.equal(s.btn('تغيير الباقة'),undefined,'finance reads only');s.csp('finance details');

 // 5) حدّ الخادم 20: «20 اشتراكاً أو أكثر» و«يُعرض أول 20 فقط.»
 for(let i=0;i<20;i++){const id=await mk('متجر '+i);await paid(id,now+2*DAY,now+9*DAY)}
 s=await screen('/app/admin',so);
 assert.ok(await until(()=>s.queue().length===3),'home');assert.equal(s.queue()[2],'20 اشتراكاً أو أكثر | تنتهي خلال 7 أيام · يُعرض أول 20 فقط. | عرض');
 assert.equal(list('h_exp').length,20,'the first 20');assert.ok(s.$('section[aria-labelledby=h_exp]').textContent.includes('يُعرض أول 20 فقط.'));
 // الصفحات: 25 في الصفحة
 s=await screen('/app/admin/subs',so);assert.ok(await until(()=>s.rows().length===25),'25 a page');
 assert.ok(s.text().includes('صفحة 1 من 2'));assert.ok(s.btn('السابق').disabled);s.click(s.btn('التالي'));
 assert.ok(await until(()=>s.rows().length===2&&s.text().includes('صفحة 2 من 2')),'page two');assert.ok(s.btn('التالي').disabled);s.csp('pages');

 for(const p of pages)p.window.close();
 srv.close();console.log('app-admin-subs OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
