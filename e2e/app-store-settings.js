// M3.2.4 (خطة M3.2): شاشة إعدادات المتجر (/app/store-settings) في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/ (تفشل إن
// غابت). يثبت: لا نموذج قبل أن يقرأ الجهاز حالة المتجر، والحقول من الإعدادات المقروءة، ورفض القيم بلا تقريب برسالة تسمّي الحقل وحدّيه،
// وsettings.set في الطابور بحمولة saveSt2 (أعداد لا نصوص، وwaNum لرقم المدير، والقوالب بما خالف الافتراضي فقط) مع التحديث المحلي،
// ثم وصولها إلى الخادم وتسجيلها في التدقيق، وأن ما يقرؤه الجهاز لا يمحو ما يكتبه المالك، وأن غير المالك لا يرى الإعدادات، والروابط.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,ResourceLoader}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الإعدادات',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(seed,at='/app/store-settings',off=false)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,beforeParse(w){
   w.__confirm=[];w.__yes=true;w.confirm=m=>{w.__confirm.push(m);return w.__yes};w.__off=off;w.__fly=0;w.fetch=(u,o)=>{if(w.__off)return Promise.reject(new TypeError('offline'));w.__fly++;return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined}).finally(()=>{w.__fly--})};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='TEXTAREA'?w.HTMLTextAreaElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const submit=async()=>{await wait(60);click([...d.querySelectorAll('main button')].find(b=>b.textContent==='حفظ الإعدادات'))};
  const notes=()=>[...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,set,click,submit,notes,stored,text:()=>$('main').textContent}};
 const say=async(s,t,why)=>assert.ok(await until(()=>s.notes().some(n=>n===t)),why+': '+t);

 // 0) قبل القراءة الأولى: لا نموذج
 let s=await screen(seedFor(r),'/app/store-settings',true);await wait(300);
 assert.equal(s.$('form'),null,'no form before the first read');assert.ok(/لم تُقرأ إعدادات المتجر على هذا الجهاز بعد/.test(s.text()));
 // 1) تُقرأ فتظهر الحقول بإعدادات المتجر
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.$('#st_stamp_fee')),'shown once read');
 assert.deepEqual(['#st_stamp_fee','#st_scrap_pct','#st_mithqal_g','#st_cur','#st_aml_usd','#st_usd_rate','#st_waste_max_pct','#st_po_tol_pct','#st_lead_days','#st_conc_pct','#st_dial','#st_mwa'].map(q=>s.$(q).value),
  ['2000','93','5','د.ع','4000','1310','3','0.5','7','50','964',''],'the fields are the store settings');
 assert.deepEqual([s.$('#st_aml_on').checked,s.$('#st_pos').checked],[false,false]);assert.ok(/مجوهرات الإعدادات/.test(s.text()));
 assert.ok(/الحد القانوني الحالي: 5,240,000 د.ع/.test(s.text()),'the legal limit: aml_usd x usd_rate');
 assert.ok(/السلام عليكم \{الاسم\}، تذكير ودّي من \{المتجر\}/.test(s.$('#tp_amanat_before').value),'the default template');
 assert.equal(s.$('#tp_custom'),null,'no free message template');
 // 2) دون اتصال: الرفض بلا تقريب
 s.w.__off=true;s.w.dispatchEvent(new s.w.Event('offline'));
 const bad=[['#st_stamp_fee','2500.5','رسم الوسم لكل قطعة: عدد صحيح من 0 إلى 10,000,000'],['#st_stamp_fee','','رسم الوسم لكل قطعة: عدد صحيح من 0 إلى 10,000,000'],
  ['#st_scrap_pct','49','سعر شراء الكسر (% من سعر اليوم): عدد صحيح من 50 إلى 100'],['#st_mithqal_g','20.5','وزن المثقال (غرام): رقم من 1 إلى 20'],
  ['#st_usd_rate','99','سعر صرف الدولار: عدد صحيح من 100 إلى 100,000'],['#st_waste_max_pct','0','أقصى هدر مقبول في الورشة (%): رقم من 0.1 إلى 50'],
  ['#st_lead_days','121','مدة التوريد الافتراضية (يوم): عدد صحيح من 1 إلى 120'],['#st_conc_pct','9','حد تنبيه التركّز (%): عدد صحيح من 10 إلى 100'],
  ['#st_aml_usd','9007199254740993','حد طلب هوية الزبون (دولار): عدد صحيح من 1 إلى 10,000,000'],
  ['#st_cur','  ','رمز العملة مطلوب، وعشرة أحرف على الأكثر'],['#st_dial','ab','مفتاح الدولة من رقم إلى أربعة أرقام'],['#st_mwa','123','رقم واتساب المدير غير صالح']];
 for(const [q,v,m] of bad){const old=s.$(q).value;s.set(q,v);await s.submit();await say(s,m,'refused '+q+'='+JSON.stringify(v));assert.equal(s.stored().outbox.length,0,'nothing queued');s.set(q,old)}
 // 3) الحفظ
 s.set('#st_stamp_fee','2500');s.set('#st_mithqal_g','4.25');s.set('#st_po_tol_pct','1.5');s.set('#st_mwa','07701234567');s.set('#st_cur',' IQD ');
 s.click(s.$('#st_aml_on'));s.click(s.$('#st_pos'));s.set('#tp_thanks','شكراً يا {الاسم}');
 await s.submit();assert.ok(await until(()=>s.stored().outbox.length===1),'queued');await say(s,'حُفظت الإعدادات','saved');
 assert.deepEqual(s.w.__confirm,[],'turning the identity rule on asks nothing');
 const tpl=JSON.stringify({thanks:'شكراً يا {الاسم}'});
 const want={stamp_fee:2500,scrap_pct:93,mithqal_g:4.25,aml_usd:4000,usd_rate:1310,waste_max_pct:3,po_tol_pct:1.5,lead_days:7,conc_pct:50,currency:'IQD',dial_code:'964',manager_wa:'9647701234567',pos_verify:1,aml_enforce:1,tpl};
 let st=s.stored();assert.deepStrictEqual([st.outbox[0].type,st.outbox[0].payload,st.outbox[0].sid],['settings.set',want,A],'the payload as saveSt2, numbers not strings');
 assert.deepEqual([st.auL[0].type,st.auL[0].det],['تعديل إعدادات','إعدادات المتجر']);
 assert.deepEqual([st.st.stamp_fee,st.st.aml_enforce,st.st.tpl,st.st.name],[2500,1,tpl,'مجوهرات الإعدادات'],'stored, the name kept');
 assert.equal(s.$('#st_mwa').value,'07701234567','the field keeps what was typed');
 // 4) يُرسل حين يعود الاتصال، ويُسجَّل في التدقيق
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'sent');
 const sv=(await call('GET','/state',null,r.token)).store;
 assert.deepEqual([sv.stamp_fee,sv.mithqal_g,sv.po_tol_pct,sv.currency,sv.manager_wa,sv.aml_enforce,sv.pos_verify,sv.tpl],[2500,4.25,1.5,'IQD','9647701234567',1,1,tpl],'on the server');
 const au=(await call('GET','/audit?limit=20',null,r.token)).rows.find(a=>a.type==='تعديل إعدادات');assert.ok(au&&/stamp_fee: 2000 ← 2500/.test(au.det)&&/aml_enforce: 0 ← 1/.test(au.det),'audited');
 assert.ok(await until(()=>s.$('#st_mwa').value==='9647701234567'),'the fields follow what was read back');
 // 5) ما يقرؤه الجهاز لا يمحو ما يكتبه المالك
 const put=fn=>{const x=JSON.parse(s.w.localStorage.getItem(C.KEY));fn(x);s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))};
 // الكتابة في التخزين بعد أن تنتهي القراءة الجارية، وإلا كتبت القراءة فوقها قيمة الخادم (فشل متقطّع تحت الحمل، M3.3.2)
 assert.ok(await until(async()=>{if(s.w.__fly)return false;await wait(150);return !s.w.__fly}),'no read in flight');
 put(x=>{x.st.lead_days=9});assert.ok(await until(()=>s.$('#st_lead_days').value==='9'),'follows the store while untouched');
 s.set('#st_conc_pct','60');put(x=>{x.st.lead_days=11});await wait(150);
 assert.deepEqual([s.$('#st_lead_days').value,s.$('#st_conc_pct').value],['9','60'],'keeps what is being edited');s.w.close();
 // إيقاف شرط هوية الزبون المفعّل يطلب تأكيداً بنص تنبيه القديمة: الرفض لا يرسل شيئاً، والقبول يرسل
 {
  s=await screen(seedFor(r));assert.ok(await until(()=>s.$('#st_aml_on')&&s.$('#st_aml_on').checked),'on, as saved');
  s.w.__off=true;s.w.dispatchEvent(new s.w.Event('offline'));
  s.set('#st_conc_pct','52');await s.submit();assert.ok(await until(()=>s.stored().outbox.length===1));assert.equal(s.w.__confirm.length,0,'still on: no question');
  s.w.__yes=false;s.click(s.$('#st_aml_on'));await s.submit();
  await say(s,'لم يُحفظ شيء: شرط هوية الزبون ما زال مفعّلاً','declined');assert.equal(s.stored().outbox.length,1,'nothing more queued');
  assert.equal(s.w.__confirm.length,1);assert.ok(s.w.__confirm[0].startsWith('تعطيل هذه القاعدة مسؤوليتك. فعّلها إن كانت الجهات الرقابية تلزمك بتسجيل بيانات الزبائن عند بلوغ الحد.'),'the old warning text');
  assert.ok(/إيقاف شرط هوية الزبون/.test(s.w.__confirm[0]));
  s.w.__yes=true;await s.submit();assert.ok(await until(()=>s.stored().outbox.length===2),'confirmed: queued');
  assert.equal(s.stored().outbox[1].payload.aml_enforce,0);assert.equal(s.w.__confirm.length,2);
  s.set('#st_conc_pct','55');await s.submit();assert.ok(await until(()=>s.stored().outbox.length===3));assert.equal(s.w.__confirm.length,2,'already off: no question');
  s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(async()=>(await call('GET','/state',null,r.token)).store.aml_enforce===0),'off on the server');s.w.close();}
 // 6) القالب المحفوظ يظهر، وإعادته إلى الافتراضي تمسح الإعداد، ومع الاتصال يُرسل بعد الحفظ مباشرة
 const {TPL_DEF}=await import('../web/src/app/templates.ts');
 s=await screen(seedFor(r));assert.ok(await until(()=>s.$('#tp_thanks')&&s.$('#tp_thanks').value==='شكراً يا {الاسم}'),'the saved template');
 s.set('#tp_thanks',TPL_DEF.thanks);await s.submit();
 assert.ok(await until(async()=>(await call('GET','/state',null,r.token)).store.tpl==='',3000),'back to the default: no template setting, sent right after saving');
 assert.ok(await until(()=>s.stored().outbox.length===0&&s.stored().st.tpl===''),'sent and read back');await wait(200);
 const put2=fn=>{const x=JSON.parse(s.w.localStorage.getItem(C.KEY));fn(x);s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))};
 put2(x=>{x.st.po_tol_pct=0});assert.ok(await until(()=>s.$('#st_po_tol_pct').value==='0'),'a zero tolerance shows as 0, not the default');s.w.close();
 // 7) غير المالك، والروابط
 await call('POST','/users',{name:'بائع',role:'seller',password:'seller-pass-1'},r.token);
 const sr=await call('POST','/auth/login',{store_id:A,name:'بائع',password:'seller-pass-1'});
 s=await screen(seedFor(sr));await wait(300);assert.equal(s.$('form'),null,'no form');assert.ok(/المالك وحده يعدّل إعدادات المتجر/.test(s.text()));s.w.close();
 const links=async x=>{const h=await screen(seedFor(x),'/app/settings');const l=[...h.d.querySelectorAll('main a')].map(a=>a.getAttribute('href'));h.w.close();return l};
 assert.ok((await links(r)).includes('/app/store-settings'));assert.ok(!(await links(sr)).includes('/app/store-settings'));
 const o=await JSDOM.fromURL(base+'/old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,x)=>fetch(new URL(u,base+'/'),x);w.localStorage.setItem(C.KEY,seedFor(r))}});
 assert.ok(await until(()=>o.window.eval('!!D.auth&&!syncing')),'old app logged in');
 o.window.eval("view='st';render()");assert.ok(await until(()=>o.window.document.querySelector('#nwt a')),'the link in the old settings');
 assert.equal(o.window.document.querySelector('#nwt a').getAttribute('href'),'/app/store-settings');o.window.close();
 console.log('APP STORE SETTINGS OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
