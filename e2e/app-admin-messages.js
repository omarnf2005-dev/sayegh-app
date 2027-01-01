// P4-U.3 (docs/migration-plan.md «P4-U: PR plan»): قسم «رسائل المنصة» في لوحة المنصة، في jsdom على الخادم الحقيقي. يثبت: القسم في القائمة
// بعد «التحليلات» للأدوار الثلاثة؛ والنموذج للمالك وحده؛ والعدّ الحي من target-count للكل والباقات والحالات والمتاجر؛ والمعاينة بالمكوّن
// نفسه الذي يراه المتجر (data-kind والعريض والوسم نصاً، والشريط للتحذير والعاجل وحدهما)؛ والرفض قبل الطلب برسائل الخادم (الطول والسطر
// والوسم والاستهداف والنهاية)؛ و«حفظ مسودة» ثم «تعديل» و«نشر» بتأكيد يذكر العدد، ورفض التأكيد بلا نشر؛ والأوقات بتوقيت بغداد مخزّنة UTC؛
// و«نسخ» و«إلغاء» بسبب وتأكيد؛ والإحصاء؛ ودعم ومالية يقرآن بلا أزرار؛ و«حد الرسائل الترويجية» و«نصوص الرسائل التلقائية» في الإعدادات،
// والنص المنشور يبقى بعد تغيير النصوص (شرط المنسّق على #348)؛ ومراقب CSP لا يلتقط شيئاً.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),A=require('../admin'),B=require('../billing'),M=require('../lib/domain/messages.ts');
const {cspWatch}=require('./csp-watch.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e'),DAY=864e5;
const local=t=>{const d=new Date(t+3*3600e3),p=n=>String(n).padStart(2,'0');return d.getUTCFullYear()+'-'+p(d.getUTCMonth()+1)+'-'+p(d.getUTCDate())+'T'+p(d.getUTCHours())+':'+p(d.getUTCMinutes())};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const owner=await A.createAdmin(db,{name:'owner1',password:'admin-pass-123',role:'owner'}),fin=await A.createAdmin(db,{name:'fin1',password:'admin-pass-123',role:'finance'}),sup=await A.createAdmin(db,{name:'sup1',password:'admin-pass-123',role:'support'});
 const mk=async(name)=>(await call('POST','/auth/register',{store_name:name,name:'مالك',password:'owner-pass-1',accept_legal:true})).store_id;
 const S1=await mk('مجوهرات النور'),S2=await mk('صاغة الموصل'),S3=await mk('ذهب الفرات');
 const pro=(await B.getPlanByCode(db,'pro')).id;
 db.prepare(`UPDATE subscriptions SET kind='paid',period='month',plan_id=?,price_snapshot='{"price_iqd":25000}',period_start=?,period_end=?,grace_ends_at=? WHERE store_id=?`).run(pro,Date.now()-DAY,Date.now()+20*DAY,Date.now()+27*DAY,S1);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),v=[],reqs=[];vc.on('jsdomError',e=>{if(!/navigation/i.test(e.message))console.error(e)});
  let watch;
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.fetch=(u,o)=>{reqs.push((o&&o.method||'GET')+' '+String(u));return fetch(new URL(u,base+'/'),o)};
   w.__asked=[];w.confirm=m=>{w.__asked.push(m);return w.__confirm!==false};
   w.sessionStorage.setItem('adm_token',seed.token);w.sessionStorage.setItem('adm_admin',JSON.stringify(seed.admin));
   watch=cspWatch(w,base,v)}});
  const w=dom.window,d=w.document,$=s=>d.querySelector(s);
  const setVal=(sel,val)=>{const el=$(sel);const P=el.tagName==='TEXTAREA'?w.HTMLTextAreaElement:el.tagName==='SELECT'?w.HTMLSelectElement:w.HTMLInputElement;Object.getOwnPropertyDescriptor(P.prototype,'value').set.call(el,val);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>{assert.ok(el,'no element to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const csp=label=>{watch.scan();assert.deepEqual(v,[],'CSP ('+label+'): '+v.join(' | '))};
  const nav=()=>[...d.querySelectorAll('nav[aria-label="أقسام المنصة"] a')].map(a=>a.textContent);
  const note=()=>{const a=$('main [role=alert],main [role=status]');return a?a.textContent:''};
  const row=title=>[...d.querySelectorAll('#mg_list li')].find(l=>l.querySelector('b').textContent===title);
  return {w,d,$,setVal,click,btn,csp,nav,note,row,reqs}};
 const sessionOf=async(name,a)=>{const r=await call('POST','/admin/api/login',{name,password:'admin-pass-123',code:totp(a.totp_secret)});return {token:r.token,admin:r.admin}};
 const so=await sessionOf('owner1',owner),sf=await sessionOf('fin1',fin),ss=await sessionOf('sup1',sup);

 // 1) القسم والنموذج للمالك، والعدّ الحي، والمعاينة بمكوّن المتجر
 let s=await screen('/app/admin/messages',so);
 assert.ok(await until(()=>s.$('main h1')&&s.$('main h1').textContent==='رسائل المنصة'&&s.$('section[aria-label=الرسائل]')),'the section');
 assert.deepEqual(s.nav().slice(0,4),['الرئيسية','المشتركون','التحليلات','رسائل المنصة'],'after analytics');
 assert.ok(/لا رسائل بعد/.test(s.d.querySelector('main').textContent));
 s.click(s.btn('+ رسالة جديدة'));
 assert.ok(await until(()=>s.$('#mg_form')),'the form');
 assert.ok(await until(()=>s.$('#mg_count').textContent==='تستهدف الآن 3 من 3 متجراً'),'all: '+s.$('#mg_count').textContent);
 s.click(s.btn('باقات'));assert.ok(await until(()=>s.$('#mg_count').textContent==='الاستهداف: من 1 إلى 500'),'no plan picked: the server\'s message');
 const planBox=name=>[...s.d.querySelectorAll('#mg_plans label')].find(l=>l.textContent===name).querySelector('input');
 assert.ok(await until(()=>s.$('#mg_plans label')));s.click(planBox((await B.getPlanByCode(db,'pro')).name));
 assert.ok(await until(()=>s.$('#mg_count').textContent==='تستهدف الآن 1 من 3 متجراً'),'one on pro: '+s.$('#mg_count').textContent);
 s.click(s.btn('حالات اشتراك'));const stBox=n=>[...s.d.querySelectorAll('#mg_states label')].find(l=>l.textContent===n).querySelector('input');
 assert.ok(await until(()=>s.$('#mg_states')));s.click(stBox('تجربة'));assert.ok(await until(()=>s.$('#mg_count').textContent==='تستهدف الآن 2 من 3 متجراً'),'two on trial');
 s.click(s.btn('متاجر بعينها'));assert.ok(await until(()=>s.$('#mg_stores')));s.setVal('#mg_stores',S2+'\n'+S3+', '+S2);
 assert.ok(await until(()=>s.$('#mg_count').textContent==='تستهدف الآن 2 من 3 متجراً'),'two by id');
 s.click(s.btn('كل المتاجر'));
 // المعاينة
 s.setVal('#mg_title','صيانة الخادم');s.setVal('#mg_body','يتوقف التطبيق **ساعة** واحدة\n<b>ليلاً</b>');s.setVal('#mg_kind','warning');
 const pv=()=>[...s.$('#mg_preview').querySelectorAll('article')];
 assert.ok(await until(()=>pv().length===2),'banner and list previews for a warning');
 assert.ok(pv().every(a=>a.getAttribute('data-kind')==='warning'&&a.querySelector('strong').textContent==='ساعة'&&!a.querySelector('b')&&a.textContent.includes('<b>ليلاً</b>')&&a.querySelector('br')),'the store\'s component: bold, line break, markup as text');
 s.setVal('#mg_kind','info');assert.ok(await until(()=>pv().length===1&&/لا تظهر في الشريط/.test(s.$('#mg_preview').textContent)),'info: the list only');
 // الرفض قبل الطلب
 const posts=()=>s.reqs.filter(r=>/^POST .*\/admin\/api\/messages$/.test(r)).length;
 s.click(s.btn('حفظ مسودة'));
 assert.ok(await until(()=>s.note()==='النص: لا يُقبل HTML، اكتب نصاً عادياً'),'markup refused before the request: '+s.note());assert.equal(posts(),0);
 s.setVal('#mg_body','يتوقف التطبيق **ساعة** واحدة\nليلاً');s.setVal('#mg_title','');s.click(s.btn('حفظ مسودة'));
 assert.ok(await until(()=>s.note()==='العنوان: من 1 إلى 120 حرف'),'title');
 s.setVal('#mg_title','x'.repeat(121));s.click(s.btn('حفظ مسودة'));assert.ok(await until(()=>s.note()==='العنوان: من 1 إلى 120 حرف'));
 s.setVal('#mg_title','صيانة الخادم');
 const start=Date.now()+DAY;s.setVal('#mg_starts',local(start));s.setVal('#mg_ends',local(start));s.click(s.btn('حفظ مسودة'));
 assert.ok(await until(()=>s.note()==='وقت النهاية بعد البداية'),'the end after the start');
 s.setVal('#mg_ends',local(start+2*DAY));assert.equal(posts(),0,'nothing sent yet');
 // مسودة ثم تعديل ثم نشر بتأكيد
 s.click(s.btn('حفظ مسودة'));
 assert.ok(await until(()=>s.note()==='حُفظت المسودة.'&&s.row('صيانة الخادم')),'saved');
 const m1=(await db.prepare("SELECT * FROM platform_messages WHERE title='صيانة الخادم'").get());
 assert.equal(m1.status,'draft');assert.equal(m1.body,'يتوقف التطبيق **ساعة** واحدة\nليلاً');assert.equal(m1.kind,'info');
 assert.equal(m1.starts_at,Math.floor(start/60e3)*60e3,'the Baghdad time stored as UTC');assert.equal(m1.ends_at,Math.floor(start/60e3)*60e3+2*DAY);
 assert.ok(/مسودة/.test(s.row('صيانة الخادم').textContent)&&/من اللوحة/.test(s.row('صيانة الخادم').textContent));
 s.click(s.btn('تعديل',s.row('صيانة الخادم')));assert.ok(await until(()=>s.$('#mg_title')&&s.$('#mg_title').value==='صيانة الخادم'&&s.$('#mg_starts').value===local(start)),'the draft in the form');
 s.setVal('#mg_kind','warning');s.w.__confirm=false;s.click(s.btn('نشر'));
 assert.ok(await until(()=>s.w.__asked.length===1),'asked');assert.equal(s.w.__asked[0],'نشر الرسالة إلى 3 متجراً من '+new Date(Math.floor(start/60e3)*60e3).toLocaleString('en-GB',{timeZone:'Asia/Baghdad',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).replace(',','')+'؟ لا يُعدَّل نصها بعد النشر.');
 await wait(200);assert.equal((await db.prepare('SELECT status FROM platform_messages WHERE id=?').get(m1.id)).status,'draft','refused: not published');
 s.w.__confirm=true;s.click(s.btn('نشر'));
 assert.ok(await until(()=>s.note()==='نُشرت الرسالة.'),'published');
 const m1b=await db.prepare('SELECT * FROM platform_messages WHERE id=?').get(m1.id);assert.equal(m1b.status,'scheduled');assert.equal(m1b.kind,'warning','the edit saved before publishing');
 assert.ok(await until(()=>/مجدولة/.test(s.row('صيانة الخادم').textContent)&&!s.btn('تعديل',s.row('صيانة الخادم'))),'scheduled, no edit');
 // نشر مباشر نشط الآن لكل المتاجر، والإحصاء بعد قراءة متجر
 s.click(s.btn('+ رسالة جديدة'));assert.ok(await until(()=>s.$('#mg_form')));
 s.setVal('#mg_title','عرض الشهر');s.setVal('#mg_body','خصم على الترقية');s.setVal('#mg_kind','promo');
 s.click(s.btn('نشر'));assert.ok(await until(()=>s.note()==='نُشرت الرسالة.'&&s.row('عرض الشهر')));
 const promo=await db.prepare("SELECT * FROM platform_messages WHERE title='عرض الشهر'").get();
 const u1=db.prepare('SELECT id FROM users WHERE store_id=?').get(S1).id;await M.storeMessages(db,S1,u1,Date.now()+1000);await M.markRead(db,S1,u1,[promo.id],Date.now()+1000);
 s.w.close();s=await screen('/app/admin/messages',so);
 assert.ok(await until(()=>s.row('عرض الشهر')&&/نشطة/.test(s.row('عرض الشهر').textContent)),'active');
 assert.ok(/المستهدف الآن 3 · سُلِّمت 1 · قُرئت 1 · أُغلقت 0/.test(s.row('عرض الشهر').textContent),'the counts: '+s.row('عرض الشهر').textContent);
 // L.12.18: العنوان والنص بالكردية، اختياريان معاً، ومعاينتهما بالكردية
 s.click(s.btn('+ رسالة جديدة'));assert.ok(await until(()=>s.$('#mg_title_ckb')&&s.$('#mg_body_ckb')),'the two Kurdish fields');
 s.setVal('#mg_title','تحديث');s.setVal('#mg_body','نص عربي');s.setVal('#mg_title_ckb','نوێکردنەوە');
 assert.ok(await until(()=>pv().length===2&&pv()[1].closest('[lang="ckb"]')&&pv()[1].querySelector('h3').textContent==='نوێکردنەوە'),'the Kurdish preview');
 const before=posts();s.click(s.btn('حفظ مسودة'));
 assert.ok(await until(()=>s.note()==='العنوان والنص بالكردية: اكتبهما معاً أو اتركهما فارغين'),'both or neither, before the request: '+s.note());assert.equal(posts(),before);
 s.setVal('#mg_body_ckb','دەقی کوردی');s.click(s.btn('حفظ مسودة'));
 assert.ok(await until(()=>s.note()==='حُفظت المسودة.'&&s.row('تحديث')),'saved with Kurdish');
 const mck=await db.prepare("SELECT title_ckb, body_ckb FROM platform_messages WHERE title='تحديث'").get();
 assert.equal(mck.title_ckb,'نوێکردنەوە');assert.equal(mck.body_ckb,'دەقی کوردی');
 s.click(s.btn('تعديل',s.row('تحديث')));assert.ok(await until(()=>s.$('#mg_title_ckb').value==='نوێکردنەوە'),'an edit opens with them');
 // نسخ وإلغاء
 s.click(s.btn('نسخ',s.row('عرض الشهر')));assert.ok(await until(()=>s.note()==='نُسخت الرسالة مسودةً جديدة.'));
 assert.ok(await until(()=>[...s.d.querySelectorAll('#mg_list li')].filter(l=>l.querySelector('b').textContent==='عرض الشهر').length===2),'the copy listed');
 s.click(s.btn('إلغاء',s.row('صيانة الخادم')));assert.ok(await until(()=>s.btn('تأكيد الإلغاء',s.row('صيانة الخادم'))));s.click(s.btn('تأكيد الإلغاء',s.row('صيانة الخادم')));
 assert.ok(await until(()=>s.note()==='اكتب سبب الإلغاء (3 أحرف على الأقل)'),'a reason first');
 s.setVal('#mg_r_'+m1.id,'تأجّلت الصيانة');s.w.__asked=[];s.click(s.btn('تأكيد الإلغاء',s.row('صيانة الخادم')));
 assert.ok(await until(()=>s.note()==='أُلغيت الرسالة.'),'cancelled');assert.equal(s.w.__asked[0],'إلغاء الرسالة «صيانة الخادم»؟ تختفي من المتاجر فوراً، ويبقى سجلّها.');
 assert.equal((await db.prepare('SELECT status FROM platform_messages WHERE id=?').get(m1.id)).status,'cancelled');
 assert.ok(await until(()=>/ملغاة/.test(s.row('صيانة الخادم').textContent)&&!s.btn('إلغاء',s.row('صيانة الخادم'))),'no cancel twice');
 const aud=await db.prepare("SELECT action,reason FROM platform_audit WHERE action LIKE 'message.%' ORDER BY rowid").all();
 assert.ok(aud.some(a=>a.action==='message.cancel'&&a.reason==='تأجّلت الصيانة'),'the reason audited');
 s.csp('owner');s.w.close();

 // 2) الدعم والمالية يقرآن بلا أزرار
 for(const [who,ses] of [['support',ss],['finance',sf]]){
  s=await screen('/app/admin/messages',ses);
  assert.ok(await until(()=>s.row('عرض الشهر')),who+' reads');assert.ok(s.nav().includes('رسائل المنصة'),who);
  assert.equal(s.btn('+ رسالة جديدة'),undefined);assert.equal(s.btn('نسخ'),undefined);assert.equal(s.btn('إلغاء'),undefined,who+': no writes');
  s.csp(who);s.w.close();
 }

 // 3) الإعدادات: حد الترويجية ونصوص الرسائل التلقائية، والمنشور يبقى بنصه
 const S=await B.getSettings(db),endT=(await db.prepare('SELECT trial_ends_at FROM subscriptions WHERE store_id=?').get(S2)).trial_ends_at;
 await M.lifecycleTick(db,endT-2*DAY);
 const life=await db.prepare("SELECT id,body FROM platform_messages WHERE source='lifecycle' AND lifecycle_key LIKE ?").get('%'+S2+'%');assert.ok(life,'a lifecycle message');
 s=await screen('/app/admin/settings',so);
 assert.ok(await until(()=>s.$('#st_promo_per_day')&&s.$('#lt_trial_3d')),'both settings');
 assert.equal(s.$('#st_promo_per_day').value,String(S.promo_per_day));assert.equal(s.$('#lt_trial_3d').value,S.lifecycle_texts.trial_3d);
 // نص غير محفوظ في قسم آخر يبقى بعد حفظ الإعدادات وإعادة قراءتها
 s.setVal('#lt_trial_3d','نص <b>جديد</b>');
 s.setVal('#st_promo_per_day','2');s.click(s.btn('حفظ الإعدادات'));assert.ok(await until(async()=>(await B.getSettings(db)).promo_per_day===2),'the limit saved');
 assert.ok(await until(()=>s.w.document.body.textContent.includes('تم حفظ الإعدادات')&&!s.btn('حفظ النصوص').disabled),'the save finished');
 await new Promise(r=>setTimeout(r,800));
 assert.equal(s.$('#lt_trial_3d').value,'نص <b>جديد</b>','an unsaved text in another section survives the reload');
 assert.equal(s.$('#st_promo_per_day').value,'2','the saved section shows the server value');
 s.click(s.btn('حفظ النصوص'));
 assert.ok(await until(()=>s.$('section[aria-labelledby=lt_h]').textContent.includes('نص الرسالة «التجربة تنتهي بعد 3 أيام»: من 1 إلى 500 حرف، سطر واحد بلا HTML')),'refused before the request');
 s.setVal('#lt_trial_3d','بقيت ثلاثة أيام على تجربتك.');s.click(s.btn('حفظ النصوص'));
 assert.ok(await until(async()=>(await B.getSettings(db)).lifecycle_texts.trial_3d==='بقيت ثلاثة أيام على تجربتك.'),'saved');
 assert.equal((await B.getSettings(db)).lifecycle_texts.pay_ok,S.lifecycle_texts.pay_ok,'the others as they were');
 assert.equal((await db.prepare('SELECT body FROM platform_messages WHERE id=?').get(life.id)).body,life.body,'a message already written keeps its text');
 // L.12.19: النصوص بالكردية تحت العربية، تُفحص قبل الطلب بتسميتها، وتُحفظ معها
 assert.equal(s.$('#lk_trial_3d').value,S.lifecycle_texts_ckb.trial_3d);assert.ok(s.$('section[aria-labelledby=lt_h]').textContent.includes('بالكردية'));
 s.setVal('#lk_pay_ok','');s.click(s.btn('حفظ النصوص'));
 assert.ok(await until(()=>s.$('section[aria-labelledby=lt_h]').textContent.includes('نص الرسالة «قبول الدفع · بالكردية»: من 1 إلى 500 حرف')),'refused before the request: '+s.$('section[aria-labelledby=lt_h]').textContent.slice(0,400));
 s.setVal('#lk_pay_ok','پارەکەت گەیشت.');s.click(s.btn('حفظ النصوص'));
 assert.ok(await until(async()=>(await B.getSettings(db)).lifecycle_texts_ckb.pay_ok==='پارەکەت گەیشت.'),'the Kurdish saved');
 assert.equal((await B.getSettings(db)).lifecycle_texts.trial_3d,'بقيت ثلاثة أيام على تجربتك.','the Arabic kept');
 s.csp('settings');s.w.close();
 s=await screen('/app/admin/settings',sf);assert.ok(await until(()=>s.$('#lt_trial_3d')));assert.ok(s.$('#lt_trial_3d').disabled&&!s.btn('حفظ النصوص'),'finance reads only');s.w.close();
 srv.close();console.log('app-admin-messages OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
