// M3.8.4 (خطة M3.8): الباقات والإعدادات والمستندات القانونية في لوحة مالك المنصة الجديدة، في jsdom على الخادم الحقيقي.
// يثبت: الباقات (الجدول بأعمدة القديمة وقيم الخادم، والنموذج للمالك بافتراضيات القديمة، والكسر قبل الطلب ورسائل الخادم، والرمز لا يتغير،
// والسعر يُكتب إصداراً جديداً، و«بلا حد»، ولا تعطيل لباقة التجربة)، والإعدادات (القيم من الخادم، والكسر قبل الطلب إلا سعر الدولار، وحدود الخادم،
// والحفظ)، والمستندات القانونية (الأنواع وإصداراتها، والمسودة الجديدة ثم تعديلها ومعاينتها نصاً لا HTML، والنشر بتأكيد ومتغيراته، والسابق
// مؤرشف)، والأدوار (الدعم قراءة فقط). ومراقب CSP لا يلتقط شيئاً في أي حالة.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),A=require('../admin'),B=require('../billing');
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
  const vc=new VirtualConsole(),v=[],reqs=[],confirms=[];vc.on('jsdomError',e=>{if(!/navigation/i.test(e.message))console.error(e)});
  let watch;
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.fetch=(u,o)=>{reqs.push(((o&&o.method)||'GET')+' '+u);return fetch(new URL(u,base+'/'),o)};w.confirm=m=>{confirms.push(m);return w.__confirm!==false};
   w.sessionStorage.setItem('adm_token',seed.token);w.sessionStorage.setItem('adm_admin',JSON.stringify(seed.admin));
   watch=cspWatch(w,base,v)}});
  const w=dom.window,d=w.document,$=s=>d.querySelector(s),text=()=>d.body.textContent;
  const type=(s,val)=>{const el=$(s);const proto=el.tagName==='TEXTAREA'?w.HTMLTextAreaElement.prototype:el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,val);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>{assert.ok(el,'no element to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const csp=label=>{watch.scan();assert.deepEqual(v,[],'CSP ('+label+'): '+v.join(' | '))};
  const rows=sel=>[...d.querySelectorAll(sel+' tbody tr')].map(r=>[...r.cells].map(c=>c.textContent));
  const dlg=()=>$('[role=dialog]');
  const msg=()=>{const a=(dlg()||d.querySelector('main')).querySelector('[role=alert],[role=status]');return a&&a.textContent};
  return {w,d,$,text,type,click,btn,csp,rows,dlg,msg,reqs,confirms}};
 const P='section[aria-label="جدول الباقات"]';

 // 1) الباقات للمالك: الجدول بقيم الخادم
 let s=await screen('/app/admin/plans',so);
 const api=(await call('GET','/admin/api/plans',null,so.token)).plans;
 assert.ok(await until(()=>s.rows(P).length===api.length),'every plan');
 assert.deepEqual([...s.d.querySelectorAll(P+' thead th')].map(t=>t.textContent),['الاسم','الرمز','شهري','3 أشهر','سنوي','فروع','مستخدمون','الميزات','مشتركون','حالة']);
 const pro=api.find(p=>p.code==='pro'),rp=s.rows(P).find(r=>r[1]==='pro');
 assert.deepEqual(rp.slice(0,7),['الاحترافية','pro',pro.prices.month==null?'—':pro.prices.month.toLocaleString('en-US'),pro.prices.quarter==null?'—':pro.prices.quarter.toLocaleString('en-US'),pro.prices.year==null?'—':pro.prices.year.toLocaleString('en-US'),pro.max_branches==null?'∞':String(pro.max_branches),pro.max_users==null?'∞':String(pro.max_users)]);
 assert.equal(s.rows(P).find(r=>r[1]==='trial')[0],'تجربة مجانية (داخلية)');assert.ok(s.rows(P).find(r=>r[1]==='trial')[9].includes('مخفية'),'internal plans are hidden');
 assert.ok(s.text().includes('تغيير السعر يسري على الاشتراكات الجديدة فقط'));
 s.csp('plans');
 // باقة جديدة بافتراضيات القديمة، والكسر قبل الطلب، والخادم الحكم
 s.click(s.btn('+ باقة جديدة'));assert.ok(await until(()=>s.$('#pl_t')&&s.$('#pl_t').textContent==='باقة جديدة'));
 assert.deepEqual(['ps','pb','pu','p1'].map(i=>s.$('#'+i).value),['100','1','3','']);assert.deepEqual(['pa','pv','pt'].map(i=>s.$('#'+i).checked),[true,true,true]);assert.equal(s.$('#pc').disabled,false);
 let n=s.reqs.length;s.type('#ps','1.5');s.click(s.btn('حفظ'));assert.ok(await until(()=>s.msg()==='الترتيب عدد صحيح'));assert.equal(s.reqs.length,n,'a fraction: no request');
 s.type('#ps','40');s.type('#p1','1000.5');s.click(s.btn('حفظ'));assert.ok(await until(()=>s.msg()==='السعر الشهري: عدد صحيح بالدينار أو فارغ'));assert.equal(s.reqs.length,n);
 s.type('#p1','50000');s.type('#pc','Bad Code');s.type('#pn','الذهبية');s.click(s.btn('حفظ'));assert.ok(await until(()=>s.msg()==='رمز الباقة: حروف إنجليزية صغيرة وأرقام و - _ (2 إلى 30)'),'the server message');
 s.type('#pc','gold');s.type('#pd','للمحلات الكبيرة');s.click(s.$('#pf_workshop'));s.click(s.$('#pf_analytics'));s.click(s.btn('حفظ'));
 assert.ok(await until(()=>s.msg()==='تم حفظ الباقة'),'saved');assert.equal(s.$('#pl_t').textContent,'تعديل باقة');assert.equal(s.$('#pc').disabled,true,'the code never changes');
 let gold=await B.getPlanByCode(db,'gold');assert.equal(gold.name,'الذهبية');assert.equal(gold.sort,40);assert.deepEqual([gold.max_branches,gold.max_users],[1,3]);assert.equal(gold.features.workshop,true);assert.equal(gold.features.analytics,true);assert.equal(gold.features.suppliers,false);
 assert.equal((await B.getPrice(db,gold.id,'month')).price_iqd,50000);assert.equal(await B.getPrice(db,gold.id,'year'),null,'no year price');
 assert.ok(await until(()=>s.rows(P).some(r=>r[1]==='gold'&&r[2]==='50,000'&&r[4]==='—'&&r[7]==='الورشة، التحليلات'&&r[9]==='مفعّلة')),'the new row');
 // تعديل السعر: إصدار جديد، والحد الفارغ بلا حد
 s.type('#p1','60000');s.type('#pb','');s.click(s.btn('حفظ'));
 const prices=()=>db.prepare("SELECT price_iqd,version FROM plan_prices WHERE plan_id=? AND period='month' ORDER BY version").all(gold.id).map(r=>[r.price_iqd,r.version]);
 assert.ok(await until(()=>prices().length===2&&s.msg()==='تم حفظ الباقة'));
 assert.deepEqual(prices(),[[50000,1],[60000,2]],'a new price version');
 assert.ok(await until(()=>s.rows(P).some(r=>r[1]==='gold'&&r[2]==='60,000'&&r[5]==='∞')),'no limit');
 s.csp('plan form');s.d.dispatchEvent(new s.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.ok(await until(()=>!s.dlg()),'Escape closes');
 // باقة التجربة المعتمدة لا تُعطَّل
 s.click([...s.d.querySelectorAll(P+' tbody button')].find(b=>b.textContent==='تجربة مجانية'));assert.ok(await until(()=>s.$('#pl_t')&&s.$('#pn').value==='تجربة مجانية'));
 s.click(s.$('#pa'));s.click(s.btn('حفظ'));assert.ok(await until(()=>s.msg()==='لا يمكن تعطيل باقة التجربة المعتمدة'));s.click(s.btn('إغلاق'));
 // الدعم: الجدول بلا نموذج
 s=await screen('/app/admin/plans',ss);assert.ok(await until(()=>s.rows(P).length===api.length+1));assert.ok(!s.btn('+ باقة جديدة'),'support: no add');assert.equal(s.d.querySelectorAll(P+' tbody button').length,0,'support: no edit');s.csp('support plans');

 // 2) الإعدادات: القيم من الخادم، والكسر قبل الطلب إلا سعر الدولار، وحدود الخادم
 s=await screen('/app/admin/settings',so);
 assert.ok(await until(()=>s.$('#st_trial_days')),'read first');
 const S0=await B.getSettings(db);
 assert.equal(s.$('#st_trial_days').value,String(S0.trial_days));assert.equal(s.$('#st_usd_rate').value,String(S0.usd_rate));assert.equal(s.$('#st_notice').value,S0.expiry_notice_days.join(', '));assert.equal(s.$('#st_trial').value,S0.trial_plan_code);
 assert.equal(s.d.querySelectorAll('section[aria-label="إعدادات المنصة"] input').length,13,'twelve fields (promo_per_day since P4-U.3) and the notice days');
 n=s.reqs.length;s.type('#st_trial_days','14.5');s.click(s.btn('حفظ الإعدادات'));assert.ok(await until(()=>s.msg()==='مدة التجربة الافتراضية (أيام): عدد صحيح'));assert.equal(s.reqs.length,n,'no request');
 s.type('#st_trial_days','10');s.type('#st_notice','7, x');s.click(s.btn('حفظ الإعدادات'));assert.ok(await until(()=>s.msg()==='أيام التنبيه: أعداد صحيحة مفصولة بفاصلة'));assert.equal(s.reqs.length,n);
 s.type('#st_notice','7، 3 1');s.type('#st_grace_days','9999');s.click(s.btn('حفظ الإعدادات'));assert.ok(await until(()=>/^قيمة grace_days يجب أن تكون بين/.test(s.msg()||'')),'the server range');
 s.type('#st_grace_days','5');s.type('#st_usd_rate','1462.5');s.type('#st_trial','partner');s.click(s.btn('حفظ الإعدادات'));
 assert.ok(await until(()=>s.msg()==='تم حفظ الإعدادات'),'saved');
 const S1=await B.getSettings(db);assert.deepEqual([S1.trial_days,S1.grace_days,S1.usd_rate,S1.trial_plan_code],[10,5,1462.5,'partner']);assert.deepEqual(S1.expiry_notice_days,[7,3,1]);
 assert.ok(await until(()=>s.$('#st_notice').value==='7, 3, 1'),'read again from the server');
 s.csp('settings');
 s=await screen('/app/admin/settings',ss);assert.ok(await until(()=>s.$('#st_trial_days')&&s.$('#st_trial_days').value==='10'));
 assert.ok([...s.d.querySelectorAll('section[aria-label="إعدادات المنصة"] input,select')].every(x=>x.disabled),'support: read only');assert.ok(!s.btn('حفظ الإعدادات'));

 // 3) المستندات القانونية
 s=await screen('/app/admin/legal',so);
 assert.ok(await until(()=>s.d.querySelectorAll('main section[aria-label]').length===3),'three kinds');
 assert.deepEqual([...s.d.querySelectorAll('main section[aria-label] h2')].map(h=>h.textContent),['شروط الاستخدام','سياسة الخصوصية','سياسة الاسترداد']);
 const L=k=>s.rows('main section[aria-label="'+k+'"]');
 assert.deepEqual(L('شروط الاستخدام'),[['لا مستندات بعد']]);assert.equal(L('سياسة الاسترداد').length,1);assert.deepEqual(L('سياسة الاسترداد')[0].slice(0,3),['v1','سياسة الاسترداد','منشور']);
 assert.ok(s.text().includes('{trial_days}'),'the variables');s.csp('legal');
 // مسودة جديدة للاسترداد
 s.click(s.btn('+ إصدار جديد',s.$('main section[aria-label="سياسة الاسترداد"]')));assert.ok(await until(()=>s.$('#lg_t')&&s.$('#lg_t').textContent==='إصدار جديد — سياسة الاسترداد'));
 s.type('#lt','سياسة الاسترداد');s.type('#lb','قصير');s.click(s.btn('حفظ كمسودة'));assert.ok(await until(()=>s.msg()==='النص قصير جداً أو طويل جداً'),'the server length');
 s.type('#lb','نراجع الطلب خلال {review_days_min} إلى {review_days_max} أيام عمل. <b>ليس HTML</b>');s.click(s.btn('حفظ كمسودة'));
 assert.ok(await until(()=>s.$('#lg_t')&&s.$('#lg_t').textContent.includes('v2')&&s.msg()==='حُفظت المسودة'&&s.$('#lb')),'the new draft opens'); // M4.1.2: والحقول، فهي تُملأ بعد أول رسم للمستند (كان سباقاً في الاختبار)
 assert.ok(s.$('#lg_t').textContent.includes('مسودة'));assert.equal(s.$('#lb').value,'نراجع الطلب خلال {review_days_min} إلى {review_days_max} أيام عمل. <b>ليس HTML</b>');
 const pre=()=>s.$('pre[aria-label="معاينة"]');
 assert.ok(await until(()=>pre()&&pre().textContent.startsWith('نراجع الطلب خلال 3 إلى 5 أيام عمل.')),'the preview with the settings');
 assert.ok(pre().textContent.includes('<b>ليس HTML</b>')&&!pre().querySelector('b'),'the preview is text, not HTML');
 assert.ok(await until(()=>L('سياسة الاسترداد').length===2&&L('سياسة الاسترداد')[0][2]==='مسودة'),'the list read again');
 // التعديل والنشر بتأكيد ومتغيراته
 s.type('#lb','نراجع الطلب خلال {review_days_min} أيام. {bad_var}');s.click(s.btn('حفظ المسودة'));assert.ok(await until(()=>s.msg()==='حُفظت المسودة'&&pre().textContent==='نراجع الطلب خلال 3 أيام. {bad_var}'),'saved and the preview read again');
 s.w.__confirm=false;n=s.reqs.length;s.click(s.btn('نشر'));await wait(150);assert.equal(s.confirms.at(-1),'نشر هذا الإصدار؟ لن يمكن تعديله بعد النشر.');assert.equal(s.reqs.length,n,'cancelled: no request');
 s.w.__confirm=true;s.click(s.btn('نشر'));assert.ok(await until(()=>s.msg()==='متغيرات غير معروفة في النص: bad_var'),'unknown variables');
 s.type('#lb','نراجع الطلب خلال {review_days_min} أيام عمل من تاريخه.');assert.equal(s.$('#lr').checked,false);s.click(s.$('#lr'));s.click(s.btn('حفظ المسودة'));
 assert.ok(await until(()=>db.prepare("SELECT requires_reacceptance r FROM legal_documents WHERE kind='refund' AND version=2").get().r===1&&s.msg()==='حُفظت المسودة'),'the re-acceptance box saved');
 s.click(s.btn('نشر'));assert.ok(await until(()=>s.msg()==='تم النشر'),'published');
 assert.ok(await until(()=>!s.$('#lb')&&!s.btn('نشر')&&s.$('#lg_t').textContent.includes('منشور')),'no editing after publishing');
 assert.deepEqual(db.prepare("SELECT version,status FROM legal_documents WHERE kind='refund' ORDER BY version").all().map(r=>[r.version,r.status]),[[1,'archived'],[2,'published']]);
 assert.ok(await until(()=>L('سياسة الاسترداد').map(r=>r[2]).join()==='منشور,مؤرشف'&&L('سياسة الاسترداد')[0][3]!=='—'),'the old version archived');
 s.csp('legal publish');s.click(s.btn('إغلاق'));assert.ok(await until(()=>!s.dlg()));
 // الدعم: المعاينة وحدها، ومسودة المالك بلا تعديل
 await call('POST','/admin/api/legal',{kind:'terms',title:'شروط مسودة',body:'نص مسودة الشروط للتجربة فقط.'},so.token);
 s=await screen('/app/admin/legal',ss);assert.ok(await until(()=>L('سياسة الاسترداد').length===2&&L('شروط الاستخدام').length===1));
 s.click(s.d.querySelector('main section[aria-label="شروط الاستخدام"] tbody button'));assert.ok(await until(()=>pre()&&pre().textContent==='نص مسودة الشروط للتجربة فقط.'&&s.$('#lg_t').textContent.includes('مسودة')),'support: a draft');
 assert.ok(!s.$('#lb')&&!s.btn('نشر'),'support: no editing a draft');s.click(s.btn('إغلاق'));assert.ok(await until(()=>!s.dlg()));
assert.ok(!s.btn('+ إصدار جديد'),'support: no new version');
 s.click([...s.d.querySelectorAll('main section[aria-label="سياسة الاسترداد"] tbody button')][0]);assert.ok(await until(()=>pre()&&pre().textContent.startsWith('نراجع الطلب خلال 3 أيام عمل')),'support: the preview');
 assert.ok(!s.$('#lb')&&!s.btn('نشر'));s.csp('support legal');

 srv.close();console.log('app-admin-catalog OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
