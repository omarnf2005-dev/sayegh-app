// اختبار واجهة لوحة مالك المنصة (/admin) في متصفح محاكى
const http=require('http'),{JSDOM,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp,totp}=require('../server'),B=require('../billing'),A=require('../admin');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const db=await open(':memory:'),srv=http.createServer(createApp(db));await new Promise(r=>srv.listen(0,r));const url='http://localhost:'+srv.address().port+'/';
 const owner=await A.createAdmin(db,{name:'owner1',password:'admin-pass-123',role:'owner'}),sup=await A.createAdmin(db,{name:'support1',password:'admin-pass-123',role:'support'});
 const api=async(m,p,b,t)=>{const r=await fetch(url+p.replace(/^\//,''),{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const stores=[];for(const n of ['محل النور','محل الفجر','محل الأمل']){const r=await api('POST','/auth/register',{store_name:n,name:'مالك',password:'password-1',password_confirm:'password-1'});stores.push(r.store_id)}
 await B.activate(db,stores[0],{planId:(await B.getPlanByCode(db,'pro')).id,period:'month'});db.prepare('UPDATE subscriptions SET period_end=?,grace_ends_at=? WHERE store_id=?').run(Date.now()+2*864e5,Date.now()+9*864e5,stores[0]);
 const errs=[],vc=new VirtualConsole();vc.on('jsdomError',e=>{if(!/Not implemented/.test(e.message))errs.push(e.message)});
 const boot=async(who)=>{const dom=await JSDOM.fromURL(url+'old/admin',{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){w.confirm=()=>true;w.fetch=(u,o)=>fetch(new URL(u,url),o)}});await wait(300);return dom.window};
 const mk=(w)=>({ev:s=>w.eval(s),val:(id,v)=>w.eval(`document.querySelector('#${id}').value=${JSON.stringify(v)}`),txt:s=>w.eval(`document.querySelector('${s}').textContent`),w});
 let {ev,val,txt,w}=mk(await boot());
 // تسجيل الدخول: رمز خاطئ ثم صحيح
 assert.ok(txt('#app').includes('دخول مدير المنصة'));
 val('ln','owner1');val('lp','admin-pass-123');val('lc','000000');await ev("doLogin()");await wait(400);assert.ok(txt('#lerr').includes('غير صحيحة'),'wrong code message');assert.ok(!ev("!!sessionStorage.getItem('adm_token')"));
 val('lc',totp(owner.totp_secret));await ev("doLogin()");await wait(900);
 assert.ok(txt('header').includes('owner1')&&txt('header').includes('المشتركون'),'logged in with nav');assert.ok(ev("!!sessionStorage.getItem('adm_token')"),'token in sessionStorage only');assert.equal(ev("localStorage.length"),0);
 // الرئيسية
 assert.ok(txt('#main').includes('اشتراكات تنتهي خلال 7 أيام')&&txt('#main').includes('محل النور'),'home shows expiring paid');assert.ok(txt('#main').includes('تجربة'));
 // المشتركون + فلاتر + ملف المحل
 ev("go('subs')");await wait(800);assert.ok(txt('#main').includes('محل الفجر')&&txt('#main').includes('(3)'),'3 subscribers');
 val('fq','النور');await ev("applyF()");await wait(800);assert.equal(ev("document.querySelectorAll('#main tr.click').length"),1);
 val('fq','');val('fs','trial');await ev("applyF()");await wait(800);assert.equal(ev("document.querySelectorAll('#main tr.click').length"),2,'status filter');
 val('fs','');await ev("applyF()");await wait(600);
 await ev(`openSub('${stores[1]}')`);await wait(900);assert.ok(txt('#mo').includes('محل الفجر')&&txt('#mo').includes('الخط الزمني')&&txt('#mo').includes('trial.started'));assert.ok(txt('#mo').includes('لا أرقام مالية'),'privacy notice');
 val('xd','7');val('xr','');await ev(`doExtend('${stores[1]}')`);await wait(500);assert.ok(txt('#toast').includes('السبب'),'reason required');
 val('xr','تعويض عن عطل');await ev(`doExtend('${stores[1]}')`);await wait(1200);const te=db.prepare('SELECT trial_ends_at FROM subscriptions WHERE store_id=?').get(stores[1]).trial_ends_at;assert.ok(te>Date.now()+20*864e5&&te<Date.now()+21.1*864e5,'extended by 7 days');
 val('mg','بغداد');val('mt','vip، جديد');val('mn','يفضّل واتساب');await ev(`doMeta('${stores[1]}')`);await wait(600);assert.equal(JSON.parse(db.prepare('SELECT tags FROM store_meta WHERE store_id=?').get(stores[1]).tags).length,2);
 val('or','ترقية هدية');val('pp',(await B.getPlanByCode(db,'advanced')).id);await ev(`doPlan('${stores[1]}')`);await wait(1200);assert.equal(db.prepare('SELECT plan_id FROM subscriptions WHERE store_id=?').get(stores[1]).plan_id,(await B.getPlanByCode(db,'advanced')).id);
 val('or','مخالفة الشروط');await ev(`doSuspend('${stores[1]}',true)`);await wait(1200);assert.equal((await B.entitlement(db,stores[1])).status,'suspended');ev("closeM()");
 // الباقات: إنشاء وتعديل بسعر جديد
 ev("go('plans')");await wait(800);assert.ok(txt('#main').includes('الأساسية')&&txt('#main').includes('25,000'));
 ev("planForm()");val('pc','gold9');val('pn','ذهبية');val('pb','2');val('pu','');val('p1','75000');val('p3','');val('p12','700000');ev("document.querySelector('#pf_workshop').checked=true");await ev("savePlan('')");await wait(1000);
 assert.ok(txt('#main').includes('ذهبية')&&txt('#main').includes('75,000'));const pid=(await B.getPlanByCode(db,'gold9')).id;assert.equal((await B.getPlan(db,pid)).features.workshop,true);assert.equal((await B.getPlan(db,pid)).max_users,null);
 ev(`planForm('${pid}')`);val('p1','80000');await ev(`savePlan('${pid}')`);await wait(1000);assert.equal((await B.getPrice(db,pid,'month')).price_iqd,80000);
 ev("planForm()");val('pc','Bad Code');val('pn','x');await ev("savePlan('')");await wait(600);assert.ok(txt('#toast').includes('رمز الباقة'),'validation error shown');ev("closeM()");
 // الإعدادات
 ev("go('settings')");await wait(800);val('st_trial_days','21');val('st_notice','10, 5, 1');await ev("saveSettings()");await wait(900);assert.equal((await B.getSettings(db)).trial_days,21);assert.deepEqual((await B.getSettings(db)).expiry_notice_days,[10,5,1]);
 // المستندات القانونية: إنشاء مسودة ونشر
 ev("go('legal')");await wait(800);assert.ok(txt('#main').includes('سياسة الاسترداد')&&txt('#main').includes('منشور'));
 ev("legalForm('terms')");val('lt','شروط الاستخدام');val('lb','نص الشروط الكامل: يلتزم المشترك بما يلي، ومدة التجربة {trial_days} يوماً، وآخر تحديث {last_updated}.');await ev("legalCreate('terms')");await wait(900);
 const dr=db.prepare("SELECT id FROM legal_documents WHERE kind='terms'").get();await ev(`legalOpen('${dr.id}')`);await wait(700);assert.ok(txt('#mo').includes('معاينة')&&txt('#mo').includes('مدة التجربة'));await ev(`legalPublish('${dr.id}')`);await wait(900);
 assert.equal(db.prepare("SELECT status FROM legal_documents WHERE id=?").get(dr.id).status,'published');const pubTxt=await api('GET','/legal/current?kind=terms');assert.ok(pubTxt.text.includes('21 يوماً'));
 // المديرون + سجل التدقيق
 ev("go('admins')");await wait(800);val('an','finance9');val('ap','finance-pass-123');val('ar','finance');await ev("addAdmin()");await wait(900);assert.ok(txt('#mo').includes('سر التحقق الثنائي'));ev("closeM()");assert.equal(db.prepare("SELECT role FROM platform_admins WHERE name='finance9'").get().role,'finance');
 ev("go('audit')");await wait(900);assert.ok(txt('#main').includes('تمديد اشتراك')&&txt('#main').includes('نشر مستند')&&txt('#main').includes('إنشاء باقة'));
 // XSS: اسم محل خبيث لا يُنفَّذ
 db.prepare('UPDATE stores SET name=? WHERE id=?').run('<img src=x onerror="window.__pwn=1">',stores[2]);ev("go('subs')");await wait(900);assert.ok(!ev("window.__pwn"),'store names are escaped');assert.ok(txt('#main').includes('<img'),'shown as text');
 // الخروج
 await ev("logout()");await wait(300);assert.ok(txt('#app').includes('دخول مدير المنصة'));assert.equal(ev("sessionStorage.length"),0);
 // دور الدعم: بلا مديرين/تدقيق، وبلا أزرار المالك
 ({ev,val,txt,w}=mk(await boot()));val('ln','support1');val('lp','admin-pass-123');val('lc',totp(sup.totp_secret));await ev("doLogin()");await wait(900);
 const nav=txt('header');assert.ok(nav.includes('المشتركون')&&!nav.includes('المديرون')&&!nav.includes('سجل التدقيق'),'support nav');
 await ev(`openSub('${stores[0]}')`);await wait(900);assert.ok(txt('#mo').includes('تمديد')&&!txt('#mo').includes('إجراءات المالك'),'support sees extend but not owner actions');ev("closeM()");
 ev("go('plans')");await wait(800);assert.ok(!txt('#main').includes('+ باقة جديدة'),'support cannot create plans');
 console.log('JS errors:',errs);assert.equal(errs.length,0);console.log('SMOKE6 OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
