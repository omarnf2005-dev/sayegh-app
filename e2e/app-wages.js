// M3.2.2 (خطة M3.2): شاشة أجور المصنعية والمنشأ (/app/wages) في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/ (تفشل إن غابت).
// يثبت: الجدول من حالة الخادم (المنشأ بترتيبه وصف «كسر» الخام)، وwage.set في الطابور بشكل setW في core.js (الحمولة واسم السجل وتفصيله)
// مع التحديث المحلي، ورفض الأجرة غير الصحيحة بلا تقريب مع إعادة الخانة، والحفظ بـ Enter، وإضافة منشأ (addO: ست wage.set بأجرة 0)
// بتحقّق الاسم، والتفعيل والتعطيل (togO: origin.set)، ثم وصول كل ذلك إلى الخادم وآخر تعديل من التدقيق، وأن غير المالك لا يرى الأجور،
// وبطاقتها في «الإدارة» ورابطها في القديمة.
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الأجور',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(seed,at='/app/wages',off=false)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const type=(el,v)=>{Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const blur=el=>el.dispatchEvent(new w.FocusEvent('focusout',{bubbles:true}));
  const enter=el=>el.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const cellOf=(o,c)=>$(`input[aria-label="أجرة ${o} عيار ${c}"]`);
  const rowOf=o=>[...d.querySelectorAll('tbody tr')].find(t=>t.querySelector('th').firstChild.textContent===o);
  const btnIn=(el,t)=>[...el.querySelectorAll('button')].find(b=>b.textContent===t);
  const msgs=()=>[...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,type,blur,enter,click,cellOf,rowOf,btnIn,msgs,stored,text:()=>$('main').textContent}};

 // 0) قبل أن يقرأ الجهاز حالة المتجر: لا جدول ولا إضافة، فلا تُرسل أجرة 0 فوق أجور منشأ موجود، ثم يظهر حين تصل
 let s=await screen(seedFor(r),'/app/wages',true);await wait(300);
 assert.equal(s.$('table'),null,'no table before the first read');assert.equal(s.$('#no'),null,'no add form');
 assert.ok(/لم تُقرأ إعدادات المتجر على هذا الجهاز بعد/.test(s.text()));
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.d.querySelectorAll('tbody tr').length===6),'shown once read');
 assert.equal(s.stored().readSid,A,'the read is marked with its store');const kept=s.w.localStorage.getItem(C.KEY);s.w.close();
 // دخول متجر ثانٍ ثم انقطاع: ما قُرئ للمتجر الأول لا يُعدّ قراءة للثاني
 const B=(await call('POST','/auth/register',{store_name:'مجوهرات ثانية',name:'سعد',password:'owner-pass-2'})).store_id;
 const rb=await call('POST','/auth/login',{store_id:B,name:'سعد',password:'owner-pass-2'});
 const two=mem();two.setItem(C.KEY,kept);C.applyLogin(two,rb);
 assert.ok(JSON.parse(two.getItem(C.KEY)).st.name,'the first store name is still in the storage');
 s=await screen(two.getItem(C.KEY),'/app/wages',true);await wait(300);
 assert.equal(s.$('table'),null,'not read for the second store');assert.ok(/لم تُقرأ إعدادات المتجر على هذا الجهاز بعد/.test(s.text()));
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.d.querySelectorAll('tbody tr').length===6&&s.stored().readSid===B),'read for the second store');s.w.close();
 // 1) المالك: الجدول من الخادم، ثم دون اتصال ليبقى ما يُكتب في الطابور
 s=await screen(seedFor(r));
 assert.ok(await until(()=>s.d.querySelectorAll('tbody tr').length===6),'5 origins and scrap');
 assert.deepEqual([...s.d.querySelectorAll('tbody th')].map(t=>t.firstChild.textContent),['عراقي محلي','إماراتي','تركي','إيطالي','هندي','كسر'],'origins in the server order, then scrap');
 assert.equal(s.rowOf('كسر').querySelectorAll('input').length,0,'scrap has no wage');assert.equal((s.rowOf('كسر').textContent.match(/— خام/g)||[]).length,6);
 assert.deepEqual([...s.d.querySelectorAll('thead th')].slice(1,7).map(t=>t.textContent),['عيار 9','عيار 14','عيار 18','عيار 21','عيار 22','عيار 24']);
 assert.ok(/لا تعديلات مسجَّلة/.test(s.text()));
 s.w.__off=true;s.w.dispatchEvent(new s.w.Event('offline'));
 let el=s.cellOf('تركي',21);assert.equal(el.value,'0');
 s.type(el,'15000');s.blur(el);assert.ok(await until(()=>s.stored().outbox.length===1),'queued on leaving the cell');
 let st=s.stored();
 assert.deepStrictEqual([st.outbox[0].type,st.outbox[0].payload,st.outbox[0].sid],['wage.set',{origin:'تركي',k:21,fee:15000},A],'the payload as setW, numbers not strings');
 assert.deepEqual([st.auL[0].type,st.auL[0].det],['تعديل أجور','تركي عيار 21: 0 ← 15000'],'the device log as setW');
 assert.equal(st.wages['تركي']['21'],15000,'stored');assert.ok(await until(()=>s.msgs().includes('حُفظ التعديل')));
 // بلا تقريب: الكسر والسالب والفارغ تُرفض وتعود الخانة
 const ERR='أجرة تركي عيار 21 يجب أن تكون عدداً صحيحاً بالدينار، صفراً أو أكثر';
 for(const bad of ['1500.5','-1','','9007199254740993']){el=s.cellOf('تركي',21);s.type(el,bad);s.blur(el);
  assert.ok(await until(()=>s.msgs().includes(ERR)&&s.cellOf('تركي',21).value==='15000'),'refused and reverted: '+JSON.stringify(bad));
  assert.equal(s.stored().outbox.length,1,'nothing queued: '+JSON.stringify(bad))}
 el=s.cellOf('تركي',21);s.type(el,'15000');s.blur(el);await wait(150);assert.equal(s.stored().outbox.length,1,'unchanged: nothing queued');
 el=s.cellOf('إماراتي',18);s.type(el,'9000');s.enter(el);assert.ok(await until(()=>s.stored().outbox.length===2),'Enter saves');
 s.blur(el);await wait(150);assert.equal(s.stored().outbox.length,2,'and leaving after Enter does not save again');
 el=s.cellOf('إماراتي',18);s.type(el,'0');s.blur(el);assert.ok(await until(()=>s.stored().outbox.length===3),'zero is a valid wage');
 assert.deepStrictEqual(s.stored().outbox[2].payload,{origin:'إماراتي',k:18,fee:0});
 el=s.cellOf('إماراتي',18);s.type(el,'9000');s.blur(el);assert.ok(await until(()=>s.stored().outbox.length===4),'and back to 9000');
 // إضافة منشأ
 const nm=s.$('#no'),add=()=>s.click(s.btnIn(s.d.querySelector('main form'),'إضافة منشأ'));
 for(const bad of ['','  ','تركي','كسر','غير محدد']){s.type(nm,bad);add();
  assert.ok(await until(()=>s.msgs().includes('اسم منشأ غير صالح أو موجود')),'refused: '+bad);assert.equal(s.stored().outbox.length,4)}
 s.type(nm,' سوري ');add();assert.ok(await until(()=>s.stored().outbox.length===10),'six wage.set');
 st=s.stored();assert.deepStrictEqual(st.outbox.slice(4).map(o=>[o.type,o.payload]),[9,14,18,21,22,24].map(k=>['wage.set',{origin:'سوري',k,fee:0}]),'addO: one per karat at 0, numbers');
 assert.ok(st.auL.slice(0,6).every(a=>a.det==='منشأ جديد: سوري'));assert.deepEqual(st.orgs.at(-1),{name:'سوري',active:true});
 assert.ok(await until(()=>s.rowOf('سوري')&&s.cellOf('سوري',9).value==='0'),'the new row');assert.equal(nm.value,'','the name is cleared');
 // التعطيل
 s.click(s.btnIn(s.rowOf('هندي'),'تعطيل'));assert.ok(await until(()=>s.stored().outbox.length===11));
 st=s.stored();assert.deepEqual([st.outbox[10].type,st.outbox[10].payload,st.auL[0].type,st.auL[0].det],['origin.set',{name:'هندي',active:false},'تعديل منشأ','هندي: تعطيل']);
 assert.ok(await until(()=>/معطَّل/.test(s.rowOf('هندي').textContent)&&s.rowOf('هندي').className.includes('opacity-50')&&s.btnIn(s.rowOf('هندي'),'تفعيل')),'shown as disabled');
 assert.equal(st.orgs.find(o=>o.name==='هندي').active,false);
 // يُرسل حين يعود الاتصال، وآخر تعديل من التدقيق
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'sent');
 const sv=await call('GET','/state',null,r.token);
 assert.deepEqual([sv.wages['تركي']['21'],sv.wages['إماراتي']['18'],sv.wages['سوري']['24']],[15000,9000,0],'on the server');
 assert.deepEqual(sv.origins.find(o=>o.name==='هندي'),{name:'هندي',active:false});
 assert.ok(await until(()=>/آخر تعديل: .* — بواسطة: أحمد \(.* ← .*\)/.test(s.text())),'the last edit from the audit');
 s.click(s.btnIn(s.rowOf('هندي'),'تفعيل'));assert.ok(await until(async()=>(await call('GET','/state',null,r.token)).origins.find(o=>o.name==='هندي').active===true,4000),'enabled again, sent at once');s.w.close();

 // 2) البائع لا يرى الأجور
 await call('POST','/users',{name:'بائع',role:'seller',password:'seller-pass-1'},r.token);
 const sr=await call('POST','/auth/login',{store_id:A,name:'بائع',password:'seller-pass-1'});
 s=await screen(seedFor(sr));await wait(300);assert.equal(s.$('table'),null,'no table');assert.ok(/المالك وحده يرى الأجور ويعدّلها/.test(s.text()));s.w.close();
 // 3) بطاقتها في «الإدارة» للمالك وحده
 const cards=async x=>{const h=await screen(seedFor(x),'/app/settings');const l=[...h.d.querySelectorAll('main a')].map(a=>a.getAttribute('href'));h.w.close();return l};
 assert.ok((await cards(r)).includes('/app/wages'),'the owner card');assert.ok(!(await cards(sr)).includes('/app/wages'),'none for the seller');
 // 4) رابط الشاشة الجديدة في أجور القديمة
 const o=await JSDOM.fromURL(base+'/old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,x)=>fetch(new URL(u,base+'/'),x);w.localStorage.setItem(C.KEY,seedFor(r))}});
 assert.ok(await until(()=>o.window.eval('!!D.auth&&!syncing')),'old app logged in');
 o.window.eval("view='pr';render()");assert.ok(await until(()=>o.window.document.querySelector('#nww a')),'the link in the old wages');
 assert.equal(o.window.document.querySelector('#nww a').getAttribute('href'),'/app/wages');o.window.close();
 console.log('APP WAGES OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
