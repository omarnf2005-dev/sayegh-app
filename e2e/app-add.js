// M3.3.3 (خطة M3.3): إضافة قطعة في /app/inventory، في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: الزر لغير المحاسب
// وبعد القراءة الأولى وحدها، والنموذج بافتراضيات addForm (والمناشئ المفعّلة وحدها)، والمثقال التلقائي، والتنبيهين، ومعاينة السعر من
// المحرك، والتحقّق قبل الطابور (الوزن وحدّه 100,000 غرام، والاسم، واسم الزبون عند الحجز)، وأن العملية والوصف والقطعة محلياً مطابقة
// لـ addItem الحقيقي في القديمة، والإضافة دون اتصال ثم الإرسال، ووصولها إلى الخادم بباركود GD.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const OLDUI=require('../test-pg/lib/old-ui.cjs'); // M4.1.2: القديمة من نسختها المجمّدة، مرجعاً للمقارنة بعد حذفها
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الإضافة',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const orgs=(await call('GET','/state',null,r.token)).origins.map(o=>o.name),T=orgs[0],OFF=orgs[1];
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});C.enqueue(ns,'wage.set',{origin:T,k:21,fee:5000});C.enqueue(ns,'origin.set',{name:OFF,active:false});
 assert.equal((await C.pushAll(ns,napi)).applied,3);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,off=false)=>{
  const html=(await (await fetch(base+'/app/inventory')).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+'/app/inventory',runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=t=>[...d.querySelectorAll('main button')].find(b=>b.textContent===t);
  const form=()=>$('#ai_f');
  const notes=()=>[...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,set,click,press,btn,form,notes,stored,text:()=>$('main').textContent}};
 const say=async(s,t,why)=>assert.ok(await until(()=>s.notes().some(n=>n.includes(t))),why+': '+t+' in '+JSON.stringify(s.notes()));

 // 1) الزر والنموذج بافتراضيات addForm
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.btn('+ إضافة قطعة')),'after the first read');
 await s.press(s.btn('+ إضافة قطعة'));assert.ok(await until(()=>s.form()),'the form');
 assert.deepEqual([s.$('#ai_n').value,s.$('#ai_w').value,s.$('#ai_k').value,s.$('#ai_o').value,s.$('#ai_s').value,s.$('#ai_st').value],['خاتم','','21',T,'جديد','1'],'the old defaults');
 assert.ok(![...s.$('#ai_o').options].some(o=>o.value===OFF),'an inactive origin is not offered');
 assert.deepEqual([...s.$('#ai_s').options].map(o=>o.value),['جديد','محجوزة','عند الورشة']);
 // 2) المثقال والتنبيهان والمعاينة
 s.set('#ai_w','18.4');assert.ok(await until(()=>s.$('#ai_m').value==='3.68'),'mithqal');
 const pv=()=>s.$('[aria-label="المعاينة"]')&&s.$('[aria-label="المعاينة"]').textContent.replace(/\s+/g,' ');
 assert.ok(await until(()=>/معدن2,226,400/.test(pv().replace(/ /g,''))&&/مصنعية18,400/.test(pv().replace(/ /g,''))&&/وسم2,000/.test(pv().replace(/ /g,''))&&/2,246,800 د.ع/.test(pv())),'the preview: '+pv());
 s.set('#ai_st','0');await say(s,'هذه القطعة غير موسومة','unstamped');s.set('#ai_st','1');assert.ok(await until(()=>!s.notes().some(n=>/غير موسومة/.test(n))));
 s.set('#ai_k','9');await say(s,'لا يوجد سعر لهذا العيار','no price');assert.equal(s.$('[aria-label="المعاينة"]'),null);s.set('#ai_k','21');
 // 3) التحقّق قبل الطابور
 const q0=s.stored().outbox.length;const save=()=>s.press(s.btn('حفظ القطعة'));
 for(const [v,m] of [['','أدخل الوزن'],['0','أدخل الوزن'],['-2','أدخل الوزن'],['100000.01','الوزن 100,000 غرام على الأكثر']]){s.set('#ai_w',v);await save();await say(s,m,'weight '+v)}
 s.set('#ai_w','4.6');s.set('#ai_n','ا'.repeat(81));await save();await say(s,'اسم القطعة 80 حرفاً على الأكثر','name');
 s.set('#ai_n','سوار');s.set('#ai_s','محجوزة');s.set('#ai_note','   ');await save();await say(s,'اكتب اسم الزبون في الملاحظة عند الحجز','reserved');
 assert.equal(s.stored().outbox.length,q0,'nothing queued');
 // 4) الحفظ: العملية والوصف والقطعة محلياً، ثم الخادم
 s.set('#ai_note',' أم علي ');s.set('#ai_b',' MY-1 ');s.w.__off=true;await save();
 await say(s,'تمت إضافة القطعة','added');assert.equal(s.form(),null,'the form closes');
 const op=s.stored().outbox.at(-1),id=op.payload.item.id;
 assert.deepEqual([op.type,{...op.payload.item,id:'x'}],['item.add',{id:'x',name:'سوار',w:4.6,k:21,origin:T,stamped:true,status:'محجوزة',note:'أم علي',barcode:'MY-1'}]);
 assert.equal(s.stored().auL[0].det,`سوار 4.6غ عيار 21 ${T} · محجوزة`);
 assert.equal(s.$('table tbody tr').dataset.id,id,'at the top of the list, offline');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'sent');
 const srvItem=async x=>(await call('GET','/state',null,r.token)).items.find(i=>i.id===x);
 assert.deepEqual((({name,w,k,origin,status,note,stamped,barcode})=>({name,w,k,origin,status,note,stamped,barcode}))(await srvItem(id)),{name:'سوار',w:4.6,k:21,origin:T,status:'محجوزة',note:'أم علي',stamped:true,barcode:'MY-1'},'on the server');
 // بلا باركود: GD وأول ثمانية أحرف، وبلا اسم: «قطعة»، ووزن 100,000 غرام بالضبط مقبول
 await s.press(s.btn('+ إضافة قطعة'));assert.ok(await until(()=>s.form()));s.set('#ai_n','  ');s.set('#ai_w','100000');await save();await say(s,'تمت إضافة القطعة','the limit itself');
 const op2=s.stored().outbox.at(-1)||null;const id2=op2?op2.payload.item.id:s.stored().items[0].id;
 assert.ok(await until(async()=>{const x=await srvItem(id2);return x&&x.barcode==='GD'+id2.slice(0,8)&&x.name==='قطعة'&&x.w===100000}),'GD barcode, default name, 100,000 g');s.w.close();
 // 4ب) M4.1.1b، مقابل e2e/keep.js في القديمة: ما كُتب في النموذج يبقى بعد مزامنة كاملة من الخادم وإعادة الرسم، والنموذج يبدأ
 // نظيفاً بعد إغلاقه وفتحه
 s=await screen(seedFor(r));assert.ok(await until(()=>s.btn('+ إضافة قطعة')));await s.press(s.btn('+ إضافة قطعة'));assert.ok(await until(()=>s.form()));
 s.set('#ai_w','7.5');s.set('#ai_n','سوار');s.set('#ai_k','24');s.set('#ai_st','0');s.$('#ai_w').focus();const node=s.$('#ai_w');
 db.prepare("UPDATE stores SET name='مجوهرات بعد المزامنة' WHERE id=?").run(r.store_id);
 s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().st&&s.stored().st.name==='مجوهرات بعد المزامنة'),'a full read from the server');await wait(150);
 assert.deepEqual([s.$('#ai_w').value,s.$('#ai_n').value,s.$('#ai_k').value,s.$('#ai_st').value],['7.5','سوار','24','0'],'kept after the sync');
 assert.ok(s.$('#ai_w')===node,'the field being typed in is the same element');
 await s.press(s.btn('+ إضافة قطعة'));assert.ok(await until(()=>!s.form()),'closed');
 await s.press(s.btn('+ إضافة قطعة'));assert.ok(await until(()=>s.form()));
 assert.deepEqual([s.$('#ai_w').value,s.$('#ai_n').value,s.$('#ai_k').value,s.$('#ai_st').value],['','خاتم','21','1'],'fresh on re-entry');s.w.close();
 // 5) مطابقة addItem الحقيقي في القديمة
 const fields={name:'خاتم فص',w:'3.25',k:'18',st:'عند الورشة',stamped:'0',barcode:'',note:'تلميع'};
 const old=new JSDOM(OLDUI.oldIndex(),{url:base+'/',runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,base+'/'),o);w.localStorage.setItem(C.KEY,seedFor(r))}});
 assert.ok(await until(()=>old.window.eval('!!D.auth&&!syncing&&D.orgs.length')));old.window.eval("sim=true;view='inv';I_.add=1;render()");
 const ov=(q,v)=>old.window.eval(`document.querySelector(${JSON.stringify(q)}).value=${JSON.stringify(v)}`);
 ov('#an',fields.name);ov('#aw',fields.w);ov('#ak',fields.k);ov('#ao',T);ov('#as2',fields.st);ov('#as',fields.stamped);ov('#ab',fields.barcode);ov('#anote',fields.note);
 old.window.eval('D.outbox=[];D.auL=[];addItem()');const od=JSON.parse(old.window.eval('JSON.stringify({outbox:D.outbox,auL:D.auL,item:D.items[0]})'));old.window.close();
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid&&s.stored().outbox.length===0));await wait(200);s.w.__off=true;s.w.eval(`(()=>{const x=JSON.parse(localStorage.getItem(${JSON.stringify(C.KEY)}));x.outbox=[];x.auL=[];localStorage.setItem(${JSON.stringify(C.KEY)},JSON.stringify(x));dispatchEvent(new Event('dhahab:store'))})()`);
 const seed2=JSON.parse(s.w.localStorage.getItem(C.KEY));assert.ok(seed2.readSid,'read before');
 assert.ok(await until(()=>s.btn('+ إضافة قطعة')));await s.press(s.btn('+ إضافة قطعة'));assert.ok(await until(()=>s.form()));
 s.set('#ai_n',fields.name);s.set('#ai_w',fields.w);s.set('#ai_k',fields.k);s.set('#ai_o',T);s.set('#ai_s',fields.st);s.set('#ai_st',fields.stamped);s.set('#ai_b',fields.barcode);s.set('#ai_note',fields.note);
 await s.press(s.btn('حفظ القطعة'));assert.ok(await until(()=>s.stored().outbox.length===1));const nd=s.stored();
 const noId=o=>({...o,payload:{item:{...o.payload.item,id:'x'}}});
 assert.deepEqual(nd.outbox.map(o=>[o.type,noId(o).payload]),od.outbox.map(o=>[o.type,noId(o).payload]),'the same operation as addItem');
 assert.deepEqual(nd.auL.map(a=>[a.type,a.det]),od.auL.map(a=>[a.type,a.det]),'the same device log line');
 const it=nd.items[0],strip=i=>({...i,id:'x',barcode:i.barcode.slice(0,2)});assert.deepEqual(strip(it),strip(od.item),'the same item locally, at the top');
 assert.equal(it.barcode,'GD'+it.id.slice(0,8));s.w.close();
 // 6) الأدوار، وقبل القراءة الأولى
 s=await screen(seedFor(sl));assert.ok(await until(()=>s.btn('+ إضافة قطعة')),'the seller adds');s.w.close();
 s=await screen(seedFor(ac));await until(()=>s.stored().readSid);await wait(300);assert.equal(s.btn('+ إضافة قطعة'),undefined,'not the accountant');s.w.close();
 s=await screen(seedFor(r),true);await wait(400);assert.equal(s.btn('+ إضافة قطعة'),undefined,'no form before the first read');s.w.close();
 // 7) بلا منشأ مفعَّل
 for(const n of orgs)C.enqueue(ns,'origin.set',{name:n,active:false});await C.pushAll(ns,napi);
 s=await screen(seedFor(r));assert.ok(await until(()=>s.btn('+ إضافة قطعة')&&s.stored().orgs.every(o=>!o.active)));await s.press(s.btn('+ إضافة قطعة'));assert.ok(await until(()=>s.form()));
 assert.equal(s.$('#ai_o').options.length,0,'no origin to pick');s.set('#ai_w','2');const q1=s.stored().outbox.length;await s.press(s.btn('حفظ القطعة'));
 await say(s,'لا توجد مناشئ مفعَّلة','no active origin');assert.equal(s.stored().outbox.length,q1);s.w.close();
 srv.close();console.log('app-add OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
