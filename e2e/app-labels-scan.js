// M3.4c.4 (docs/migration-plan.md «M3.4c: PR plan»، القرار 9، موافقة المالك الصريحة 2026-12-24): المسح بعد التطبيع في jsdom على الخادم
// الحقيقي، من نسخة الاختبار web/dist-e2e/، والملصقات معطّلة (الافتراضي) لأن التطبيع لا يتبع الإعداد. يثبت: في البيع، باركود كتبه القارئ
// ولوحة المفاتيح عربية (Arabic 101)، أو بأرقام عربية هندية، أو بحالة أحرف أخرى، يضيف القطعة كالمسح العادي؛ والمطابقة الحرفية أولاً (قطعة
// باركودها عربي حرفياً)؛ وما طابق قطعتين لا يختار، ولا قطعة لنص مجهول. ونص QR هو نص الباركود نفسه. وفي المخزون بحث لا يجد شيئاً بالنص
// يجد القطعة بالباركود بعد التطبيع، ويقول ذلك، والبحث العادي كما كان.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),N=require('../web/src/labels/scan.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات المسح',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name;
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});
 const it=(id,name,w,x={})=>C.enqueue(ns,'item.add',{item:{id,name,w,k:21,origin:T,stamped:true,status:'جديد',note:'',...x}});
 it('itm-001','قلادة فينيسي',18.4,{barcode:'GD3f2a1b9c'});it('itm-002','سوار رقمي',12,{barcode:'4501239'});it('itm-003','خاتم عربي',4.6,{barcode:'ذهب'});
 it('itm-004','حلق صغير',2.5,{barcode:'ab'});it('itm-005','حلق كبير',3.5,{barcode:'AB'});it('itm-006','طقم ذهب أبيض',20);
 const pr=await C.pushAll(ns,napi);assert.equal(pr.applied,7,JSON.stringify(pr));
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(at)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.fetch=(u,o)=>fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seedFor(r))}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(v)=>{const el=$('input[type=search]');Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const enter=()=>$('input[type=search]').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  const notes=()=>[...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent);
  const lines=()=>[...d.querySelectorAll('[data-line]')].map(x=>x.dataset.line);
  const rows=()=>[...d.querySelectorAll('tr[data-id]')].map(x=>x.dataset.id);
  return {w,d,$,set,enter,notes,lines,rows};
 };
 // البيع: كل مسح ثم Enter، والسلة تتبعه
 let s=await screen('/app/sale');assert.ok(await until(()=>s.$('input[type=search]')&&C.load(s.w.localStorage).readSid),'the sale screen, read');
 assert.equal(JSON.parse(s.w.localStorage.getItem('dhahab_labels_v1')).settings.on,false,'labels off: normalising does not depend on them');
 const scan=async(code,want,why)=>{s.set(code);await wait(40);s.enter();assert.ok(await until(()=>JSON.stringify(s.lines())===JSON.stringify(want)),why+': '+code+' → '+JSON.stringify(s.lines())+' '+JSON.stringify(s.notes()))};
 assert.equal(N.onArabic101('GD3f2a1b9c'),'لأ]3ب2ش1لا9ؤ');
 await scan('لأ]3ب2ش1لا9ؤ',['itm-001'],'the Arabic layout');
 assert.equal(s.$('input[type=search]').value,'','cleared as a scan');
 await scan('٤٥٠١٢٣٩',['itm-001','itm-002'],'Arabic-Indic digits');
 await scan('ذهب',['itm-001','itm-002','itm-003'],'an Arabic barcode, exactly');
 await scan('ab',['itm-001','itm-002','itm-003','itm-004'],'exact wins over the other case');
 s.set('aB');await wait(40);s.enter();assert.ok(await until(()=>s.notes().some(n=>n.includes('لا قطعة بهذا الباركود: aB'))),'two pieces match: no pick');
 assert.deepEqual(s.lines(),['itm-001','itm-002','itm-003','itm-004']);
 s.set('GD3F2A1B9C');await wait(40);s.enter();await wait(150);assert.deepEqual(s.lines(),['itm-001','itm-002','itm-003','itm-004'],'another case of a piece already in: still once');
 s.set('لا شيء');await wait(40);s.enter();assert.ok(await until(()=>s.notes().some(n=>n.includes('لا قطعة بهذا الباركود: لا شيء'))),'unknown');
 s.w.close();
 // المخزون: بحث بلا نتيجة بالنص يجد بالباركود بعد التطبيع ويقول ذلك، والبحث العادي كما كان
 s=await screen('/app/inventory');assert.ok(await until(()=>s.rows().length===6),'the list');
 s.set('حلق');assert.ok(await until(()=>JSON.stringify(s.rows())===JSON.stringify(['itm-004','itm-005'])),'a name, as before');
 assert.ok(!s.notes().some(n=>/وُجدت بالباركود/.test(n)));
 s.set('لأ]3ب2ش1لا9ؤ');assert.ok(await until(()=>JSON.stringify(s.rows())===JSON.stringify(['itm-001'])),'found by its barcode on the Arabic layout');
 assert.ok(s.notes().some(n=>n.includes('وُجدت بالباركود GD3f2a1b9c بعد تصحيح ما كتبه القارئ')),JSON.stringify(s.notes()));
 s.set('٤٥٠١٢٣٩');assert.ok(await until(()=>JSON.stringify(s.rows())===JSON.stringify(['itm-002'])),'Arabic-Indic digits');
 s.set('aB');assert.ok(await until(()=>s.rows().length===0&&/لا توجد قطع/.test(s.$('main').textContent)),'two pieces match: nothing');
 s.set('ذهب');assert.ok(await until(()=>JSON.stringify(s.rows())===JSON.stringify(['itm-003','itm-006'])),'text found: every match, the barcode not alone');
 s.set('4501');assert.ok(await until(()=>JSON.stringify(s.rows())===JSON.stringify(['itm-002'])),'a part of a barcode, as before');
 assert.ok(!s.notes().some(n=>/وُجدت بالباركود/.test(n)),'no note for a plain match');
 s.w.close();
 srv.close();console.log('app-labels-scan OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
