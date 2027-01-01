// M3.8.5 (خطة M3.8): المديرون وسجل التدقيق في لوحة مالك المنصة الجديدة، في jsdom على الخادم الحقيقي بمديرين ورموز حقيقية.
// يثبت: المديرون للمالك وحده (الجدول، والإضافة ورسالة الخادم، والسر ورابط otpauth ورمز QR مرة واحدة، ولا شيء منها في أي تخزين ولا يبقى بعد
// «تم»، والسر يعمل في الدخول، والتعطيل والتفعيل، ولا تعطيل لآخر مالك، وتصفير التحقق الثنائي بتأكيد وسرّه الجديد)؛ وسجل التدقيق للمالك والمالية
// (الأعمدة والتسميات، والتصفية ببداية الإجراء، والصفحات، ولا سجلات)؛ والأدوار. ومراقب CSP لا يلتقط شيئاً في أي حالة. ومنذ BM.6: «تغيير
// الاسم» بتأكيده ورسائل الخادم، والاسم الجديد يدخل، واسم المالك نفسه في الجلسة والترويسة بعد تغييره.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp,openSeed}=require('../lib/auth/totp.ts'),A=require('../admin'),{qrPath}=require('../web/src/admin/admins.ts');
const {cspWatch}=require('./csp-watch.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const owner=await A.createAdmin(db,{name:'owner1',password:'admin-pass-123',role:'owner'}),fin=await A.createAdmin(db,{name:'fin1',password:'admin-pass-123',role:'finance'}),sup=await A.createAdmin(db,{name:'sup1',password:'admin-pass-123',role:'support'});
 // L4: a code signs in once (platform_admins.totp_step); this script signs the same admins in several times within one 30-second
 // step, so each sign-in first clears the stored step, as if the next step had come
 const fresh=()=>db.prepare('UPDATE platform_admins SET totp_step=0').run();
 const sessionOf=async(name,a)=>{fresh();const r=await call('POST','/admin/api/login',{name,password:'admin-pass-123',code:totp(a.totp_secret)});return {token:r.token,admin:r.admin}};
 const so=await sessionOf('owner1',owner),sf=await sessionOf('fin1',fin),ss=await sessionOf('sup1',sup);

 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),v=[],reqs=[],confirms=[],logs=[];vc.on('jsdomError',e=>{if(!/navigation/i.test(e.message))console.error(e)});
  for(const k of ['log','info','warn','error','debug'])vc.on(k,(...a)=>logs.push(a.join(' ')));
  let watch;
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.fetch=(u,o)=>{reqs.push(((o&&o.method)||'GET')+' '+u);return fetch(new URL(u,base+'/'),o)};w.confirm=m=>{confirms.push(m);return w.__confirm!==false};
   w.sessionStorage.setItem('adm_token',seed.token);w.sessionStorage.setItem('adm_admin',JSON.stringify(seed.admin));
   watch=cspWatch(w,base,v)}});
  const w=dom.window,d=w.document,$=s=>d.querySelector(s),text=()=>d.body.textContent;
  const type=(s,val)=>{const el=$(s);const proto=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,val);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>{assert.ok(el,'no element to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const csp=label=>{watch.scan();assert.deepEqual(v,[],'CSP ('+label+'): '+v.join(' | '))};
  const rows=sel=>[...d.querySelectorAll(sel+' tbody tr')].map(r=>[...r.cells].map(c=>c.textContent));
  const dlg=()=>$('[role=dialog]');
  const msg=()=>{const a=d.querySelector('main [role=alert],main [role=status]');return a&&a.textContent};
  const rowOf=name=>[...d.querySelectorAll('section[aria-label="جدول المديرين"] tbody tr')].find(r=>r.cells[0].textContent.startsWith(name));
  const stores=()=>JSON.stringify([Object.entries(w.sessionStorage),Object.entries(w.localStorage)]);
  return {w,d,$,text,type,click,btn,csp,rows,dlg,msg,rowOf,stores,reqs,confirms,logs}};
 const T='section[aria-label="جدول المديرين"]';

 // 1) المديرون للمالك
 let s=await screen('/app/admin/admins',so);
 assert.ok(await until(()=>s.rows(T).length===3),'three admins');
 assert.deepEqual([...s.d.querySelectorAll(T+' thead th')].map(t=>t.textContent),['الاسم','الدور','الحالة','آخر دخول','']);
 assert.deepEqual(s.rows(T).map(r=>r.slice(0,3)),[['owner1 (أنت)','مالك','فعّال'],['fin1','مالية','فعّال'],['sup1','دعم','فعّال']]);
 assert.notEqual(s.rows(T)[0][3],'—','the last login');
 assert.deepEqual([...s.$('#ar').options].map(o=>o.value+':'+o.textContent),['support:دعم','finance:مالية','owner:مالك']);assert.equal(s.$('#ap').type,'password');
 s.csp('admins');
 // الإضافة: رسالة الخادم، ثم السر ورابطه ورمزه مرة واحدة
 s.type('#an','new1');s.type('#ap','short');s.click(s.btn('إضافة'));assert.ok(await until(()=>s.msg()==='كلمة المرور 10 أحرف على الأقل'),'the server message');
 s.type('#ap','new-pass-1234');s.type('#ar','finance');s.click(s.btn('إضافة'));
 assert.ok(await until(()=>s.dlg()&&s.$('#ad_t').textContent==='تم إنشاء المدير'),'the secret dialog');
 // FX.7 (SEC-6): البذرة مشفّرة في القاعدة، فيُقارَن ما يعرضه الحوار بها بعد فكّها
 const na0=db.prepare("SELECT * FROM platform_admins WHERE name='new1'").get(),na={...na0,totp_secret:openSeed(na0.totp_secret)};assert.equal(na.role,'finance');assert.ok(na0.totp_secret.startsWith('v2:')&&!na0.totp_secret.includes(na.totp_secret),'sealed in the database');
 const codes=[...s.dlg().querySelectorAll('code')].map(c=>c.textContent);assert.equal(codes[0],na.totp_secret,'the secret');assert.ok(codes[1].startsWith('otpauth://totp/')&&codes[1].includes('secret='+na.totp_secret),'the otpauth link');
 assert.ok(s.dlg().textContent.includes('احتفظ بسر التحقق الثنائي الآن — لن يُعرض مرة أخرى.'));
 const svg=s.dlg().querySelector('svg[role=img]');assert.equal(svg.getAttribute('aria-label'),'رمز QR لإعداد التحقق الثنائي');assert.equal(svg.querySelector('path').getAttribute('d'),qrPath(codes[1]).d,'the QR of the link');
 assert.equal(svg.getAttribute('viewBox'),'0 0 '+qrPath(codes[1]).size+' '+qrPath(codes[1]).size);
 assert.ok(!s.stores().includes(na.totp_secret),'the secret in no storage');assert.ok(!s.logs.join(' ').includes(na.totp_secret),'and in no log');
 assert.equal(s.$('#ap').value,'','the password field is cleared');
 s.csp('secret');
 s.click(s.btn('تم'));assert.ok(await until(()=>!s.dlg()),'done closes');assert.ok(!s.text().includes(na.totp_secret),'the secret is gone from the page');
 assert.ok(await until(()=>s.rows(T).length===4&&s.rowOf('new1').cells[1].textContent==='مالية'),'the new row');
 assert.ok((await call('POST','/admin/api/login',{name:'new1',password:'new-pass-1234',code:totp(codes[0])})).token,'the shown secret signs in');
 // التعطيل والتفعيل، ولا تعطيل لآخر مالك
 s.click(s.btn('تعطيل',s.rowOf('new1')));assert.ok(await until(()=>s.msg()==='عُطّل new1'&&s.rowOf('new1').cells[2].textContent==='معطّل'));assert.equal(db.prepare("SELECT active FROM platform_admins WHERE name='new1'").get().active,0);
 s.click(s.btn('تفعيل',s.rowOf('new1')));assert.ok(await until(()=>s.msg()==='فُعّل new1'&&s.rowOf('new1').cells[2].textContent==='فعّال'));
 s.click(s.btn('تعطيل',s.rowOf('owner1')));assert.ok(await until(()=>s.msg()==='يجب أن يبقى مالك واحد فعّال على الأقل'),'the last owner');assert.equal(db.prepare("SELECT active FROM platform_admins WHERE name='owner1'").get().active,1);
 // تصفير التحقق الثنائي بتأكيد
 s.w.__confirm=false;let n=s.reqs.length;s.click(s.btn('تصفير التحقق الثنائي',s.rowOf('sup1')));await wait(150);assert.equal(s.confirms.at(-1),'تصفير التحقق الثنائي لهذا المدير؟');assert.equal(s.reqs.length,n,'cancelled: no request');
 s.w.__confirm=true;s.click(s.btn('تصفير التحقق الثنائي',s.rowOf('sup1')));
 assert.ok(await until(()=>s.dlg()&&s.$('#ad_t').textContent==='سر جديد'),'the new secret');
 const ns=openSeed(db.prepare("SELECT totp_secret FROM platform_admins WHERE name='sup1'").get().totp_secret);assert.notEqual(ns,sup.totp_secret);
 assert.equal(s.dlg().querySelector('code').textContent,ns);assert.ok(s.dlg().textContent.includes('sup1'));assert.ok(s.dlg().querySelector('svg[role=img] path'));
 assert.ok(!s.stores().includes(ns),'in no storage');
 s.d.dispatchEvent(new s.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.ok(await until(()=>!s.dlg()),'Escape closes');assert.ok(!s.text().includes(ns));
 s.csp('reset');
 // BM.6: تغيير الاسم
 const field=nm=>s.rowOf(nm).querySelector('form input'),saveName=nm=>s.click(s.btn('حفظ الاسم',s.rowOf(nm)));
 s.click(s.btn('تغيير الاسم',s.rowOf('new1')));assert.ok(await until(()=>field('new1')),'the field in the row');assert.equal(field('new1').value,'new1','starts with the current name');
 s.type('#'+field('new1').id,'ab');saveName('new1');assert.ok(await until(()=>s.msg()==='اسم المدير من 3 إلى 40 حرفاً'),'too short, from the server');
 s.type('#'+field('new1').id,'fin1');saveName('new1');assert.ok(await until(()=>s.msg()==='الاسم مستخدم لمدير آخر'),'a taken name');
 n=s.confirms.length;s.type('#'+field('new1').id,'new1');saveName('new1');assert.ok(await until(()=>s.msg()==='الاسم الجديد مثل الحالي'),'the same name');assert.equal(s.confirms.length,n,'no confirm for the same name');
 s.w.__confirm=false;n=s.reqs.length;s.type('#'+field('new1').id,'new2');saveName('new1');await wait(150);
 assert.equal(s.confirms.at(-1),'سيدخل new1 من الآن باسم new2، وتبقى العمليات القديمة باسمه الأول.');assert.equal(s.reqs.length,n,'declined: nothing sent');
 s.w.__confirm=true;saveName('new1');assert.ok(await until(()=>s.msg()==='تغيّر الاسم. يدخل من الآن باسم new2.'),'renamed');
 assert.ok(await until(()=>s.rowOf('new2')&&!s.rowOf('new1')&&!field('new2')),'the new name in the table, the field closed');
 fresh(); assert.ok((await call('POST','/admin/api/login',{name:'new2',password:'new-pass-1234',code:totp(codes[0])})).token,'signs in with the new name');
 s.click(s.btn('تغيير الاسم',s.rowOf('owner1')));assert.ok(await until(()=>field('owner1')));s.type('#'+field('owner1').id,'owner-main');saveName('owner1');
 assert.ok(await until(()=>s.msg()==='تغيّر الاسم. يدخل من الآن باسم owner-main.'),'the owner renamed');
 assert.equal(JSON.parse(s.w.sessionStorage.getItem('adm_admin')).name,'owner-main','the session');assert.ok(await until(()=>s.text().includes('owner-main · مالك')),'the header');
 assert.ok(await until(()=>s.rowOf('owner-main')&&s.rowOf('owner-main').cells[0].textContent==='owner-main (أنت)'),'still himself');
 s.csp('rename');
 // المالية والدعم: ليس لدورهما، بلا طلب
 // FX.6 (SEC-4): تصفير التحقق الثنائي لـ sup1 أعلاه أنهى جلسته ss، فيدخل من جديد بسرّه الجديد
 const ss2=await sessionOf('sup1',{totp_secret:ns});
 for(const seed of [sf,ss2]){s=await screen('/app/admin/admins',seed);assert.ok(await until(()=>s.text().includes('هذا القسم ليس لدورك.')));await wait(100);assert.ok(!s.reqs.some(r=>r.includes('/admin/api/admins')),'no request')}

 // 2) سجل التدقيق
 const t0=Date.now();for(let i=0;i<30;i++)db.prepare("INSERT INTO platform_audit(t,admin_id,admin_name,role,action,target,reason,ip) VALUES(?,?,?,?,?,?,?,?)").run(t0+i,owner.id,'owner1','owner','plan.update','pro','سبب '+i,'10.0.0.'+i);
 s=await screen('/app/admin/audit',so);
 const AU='section[aria-label="سجل التدقيق"]';
 assert.ok(await until(()=>s.rows(AU).length===25),'the first page of 25');
 assert.equal(s.$('main h1').textContent,'سجل التدقيق للإضافة فقط');
 assert.deepEqual([...s.d.querySelectorAll(AU+' thead th')].map(t=>t.textContent),['الوقت','المدير','الإجراء','الهدف','السبب','IP']);
 const top=s.rows(AU)[0];assert.deepEqual(top.slice(1),['owner1 مالك','تعديل باقة','pro','سبب 29','10.0.0.29'],'newest first');
 assert.ok(s.text().includes('صفحة 1 من'));const pages=(await call('GET','/admin/api/audit',null,so.token)).pages;assert.ok(s.text().includes('صفحة 1 من '+pages));
 s.click(s.btn('التالي'));assert.ok(await until(()=>s.text().includes('صفحة 2 من '+pages)),'the next page');
 s.type('#aa','admin.');s.click(s.btn('تصفية'));assert.ok(await until(()=>s.text().includes('صفحة 1 من 1')&&s.rows(AU).every(r=>['إنشاء مدير','تعديل مدير','دخول'].includes(r[2]))),'filtered by the action prefix');
 assert.ok(s.rows(AU).some(r=>r[2]==='إنشاء مدير'&&r[3]==='new1'),'the admin it added');assert.ok(s.rows(AU).some(r=>r[2]==='تعديل مدير'&&r[3]==='sup1'));
 assert.ok(s.reqs.at(-1).endsWith('/admin/api/audit?page=1&action=admin.'));
 s.type('#aa','payment.');s.click(s.btn('تصفية'));assert.ok(await until(()=>s.rows(AU).length===1&&s.rows(AU)[0][0]==='لا سجلات'),'no rows');
 s.csp('audit');
 s=await screen('/app/admin/audit',sf);assert.ok(await until(()=>s.rows(AU).length===25),'finance: the audit');s.csp('finance audit');
 s=await screen('/app/admin/audit',ss2);assert.ok(await until(()=>s.text().includes('هذا القسم ليس لدورك.')),'support: not yours');await wait(100);assert.ok(!s.reqs.some(r=>r.includes('/admin/api/audit')));

 srv.close();console.log('app-admin-admins OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
