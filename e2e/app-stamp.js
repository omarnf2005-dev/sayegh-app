// M3.3.4 (خطة M3.3): الوسم في تفاصيل القطعة (/app/inventory)، في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: نموذج
// رقم الوسمة لقطعة غير موسومة وحدها وللمالك وحده كما stamp في القديمة، والرقم إلزاماً، وأن العملية والوصف والقطعة محلياً مطابقة لـ stamp
// الحقيقي في القديمة، والعرض بعدها (اللوحة والجدول والشريحة)، ودون اتصال ثم الإرسال، ووصولها إلى الخادم.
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الوسم',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name;
 const it=(id,name,stamped)=>C.enqueue(ns,'item.add',{item:{id,name,w:5,k:21,origin:T,stamped,status:'جديد',note:''}});
 it('stm-001','محبس رجالي',false);it('stm-002','خاتم موسوم',true);it('stm-003','سوار للمقارنة',false);it('stm-004','حلق دون اتصال',false);
 assert.equal((await C.pushAll(ns,napi)).applied,4);
 const srvItem=async id=>(await call('GET','/state',null,r.token)).items.find(i=>i.id===id);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async seed=>{
  const html=(await (await fetch(base+'/app/inventory')).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+'/app/inventory',runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=false;w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const name=id=>d.querySelector(`tr[data-id="${id}"] button`),panel=()=>$('[role=dialog]');
  const pbtn=t=>panel()&&[...panel().querySelectorAll('button')].find(b=>b.textContent===t);
  const chip=t=>[...d.querySelectorAll('[role=group] button')].find(b=>b.textContent.startsWith(t));
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const row=id=>d.querySelector(`tr[data-id="${id}"]`).textContent;
  const openItem=async id=>{assert.ok(await until(()=>name(id)));if(!panel()||!panel().textContent.includes(stored().items.find(i=>i.id===id).name))await press(name(id));assert.ok(await until(()=>panel()&&panel().querySelector('h2').textContent===stored().items.find(i=>i.id===id).name))};
  return {w,d,$,set,press,name,panel,pbtn,chip,stored,row,openItem}};

 // 1) المالك: النموذج لغير الموسومة وحدها، والرقم إلزاماً
 let s=await screen(seedFor(r));await s.openItem('stm-002');assert.equal(s.$('#ip_sn'),null,'a tagged item: no form');
 await s.openItem('stm-001');assert.ok(s.$('#ip_sn')&&s.pbtn('تم الوسم'),'the form');assert.ok(s.chip('غير موسومة 3'));
 const q0=s.stored().outbox.length;s.set('#ip_sn','   ');await s.press(s.pbtn('تم الوسم'));assert.ok(await until(()=>/أدخل رقم الوسمة/.test(s.panel().textContent)),'required');
 assert.equal(s.stored().outbox.length,q0,'nothing queued');
 // 2) الوسم: العملية والوصف، والعرض بعدها، والخادم
 s.set('#ip_sn',' 004182 ');await s.press(s.pbtn('تم الوسم'));
 assert.ok(await until(()=>/سُجّل الوسم برقم 004182/.test(s.panel().textContent)&&/موسومة ✓/.test(s.panel().textContent)),'tagged');
 assert.ok(/· وسمة 004182/.test(s.panel().textContent),'the number under the name');assert.equal(s.$('#ip_sn'),null,'no form any more');
 assert.ok(await until(()=>!/غير موسومة/.test(s.row('stm-001'))&&s.chip('غير موسومة 2')),'the table and the chip');
 assert.ok(await until(async()=>{const x=await srvItem('stm-001');return x.stamped&&x.stamp_no==='004182'}),'on the server');
 // 3) دون اتصال
 await s.openItem('stm-004');s.w.__off=true;s.set('#ip_sn','A-77');await s.press(s.pbtn('تم الوسم'));
 assert.ok(await until(()=>s.stored().outbox.some(o=>o.type==='item.stamp'&&o.payload.item_id==='stm-004')),'queued');
 const op=s.stored().outbox.find(o=>o.type==='item.stamp');assert.deepEqual(op.payload,{item_id:'stm-004',stamp_no:'A-77'});
 assert.equal(s.stored().auL[0].det,'حلق دون اتصال · وسمة A-77');assert.ok(!/غير موسومة/.test(s.row('stm-004')),'shown at once');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(async()=>(await srvItem('stm-004')).stamp_no==='A-77'),'sent');
 const mine=s.stored();s.w.close();
 // 4) مطابقة stamp الحقيقي في القديمة
 const old=new JSDOM(OLDUI.oldIndex(),{url:base+'/',runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=()=>Promise.reject(new TypeError('offline'));w.localStorage.setItem(C.KEY,seedFor(r))}});
 await wait(300);old.window.eval(`D.items=${JSON.stringify(mine.items)};D.outbox=[];D.auL=[];sim=true;view='rp';render()`);
 assert.ok(await until(()=>old.window.document.querySelector('#snstm-003')),'the old tagging field');
 old.window.eval("document.querySelector('#snstm-003').value='  99-1 ';stamp('stm-003')");const od=JSON.parse(old.window.eval('JSON.stringify({outbox:D.outbox,auL:D.auL,item:D.items.find(i=>i.id==="stm-003")})'));old.window.close();
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid&&!s.stored().outbox.length));await wait(200);s.w.__off=true;
 s.w.eval(`(()=>{const x=JSON.parse(localStorage.getItem(${JSON.stringify(C.KEY)}));x.items=${JSON.stringify(mine.items)};x.outbox=[];x.auL=[];localStorage.setItem(${JSON.stringify(C.KEY)},JSON.stringify(x));dispatchEvent(new Event('dhahab:store'))})()`);
 await s.openItem('stm-003');s.set('#ip_sn','  99-1 ');await s.press(s.pbtn('تم الوسم'));assert.ok(await until(()=>s.stored().outbox.length===1));const nd=s.stored();
 assert.deepEqual(nd.outbox.map(o=>[o.type,o.payload]),od.outbox.map(o=>[o.type,o.payload]),'the same operation as stamp');
 assert.deepEqual(nd.auL.map(a=>[a.type,a.det]),od.auL.map(a=>[a.type,a.det]),'the same device log line');
 assert.deepEqual(nd.items.find(i=>i.id==='stm-003'),od.item,'the same item locally');s.w.close();
 // 5) الأدوار: البائع والمحاسب بلا نموذج الوسم (القديمة للمالك وحده)
 for(const x of [sl,ac]){s=await screen(seedFor(x));await s.openItem('stm-003');assert.equal(s.$('#ip_sn'),null,x.user.role+': no tagging form');s.w.close()}
 srv.close();console.log('app-stamp OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
