// BM.7 (خطة BM): شاشات مدير الفرع في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/ (تفشل إن غابت). يثبت: الأقسام التي يراها
// (البيع والمخزون والأمانات والزبائن والتقارير والإدارة، ولا التحليلات)، وبطاقتي «المستخدمون» و«المراجعة» وحدهما في الإدارة، والمستخدمين
// لفرعه (بائع وحده في الدور، وفرعه ثابتاً، وأزرار الصف لبائعي فرعه وحدهم، ولا «تغيير الاسم»، والإضافة في فرعه)، والمراجعة بتعارضات فرعه
// و«تمت المعالجة»، والتقارير بلا تبويب الامتثال، وجملة «تعرض بيانات فرع … وحده.» في الثلاث، والرئيسية «(فرعك)» بلا الخزينة، والخزينة
// ممنوعة. والمحاسب في فرعه يرى الجملة في التقارير، والمالك لا يراها، والبائع بلا التقارير.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الفروع',name:'أحمد',password:'owner-pass-1'})).store_id;
 const login=(name,password)=>call('POST','/auth/login',{store_id:A,name,password});
 const o=await login('أحمد','owner-pass-1');
 db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('b2',?,'الكرادة',1)").run(A);
 for(const [name,role,branch_id] of [['كريم','manager','b2'],['سعد','seller','b2'],['سارة','accountant','b2'],['علي','seller','main'],['ليلى','manager','main']]){
  const x=await call('POST','/users',{name,role,password:name+'-pass-1',branch_id},o.token);assert.ok(x.ok||x.id||x.user,'made '+name+': '+JSON.stringify(x))}
 const m=await login('كريم','كريم-pass-1'),acc=await login('سارة','سارة-pass-1'),sel=await login('علي','علي-pass-1');assert.equal(m.user.role,'manager');
 const cf=db.prepare("INSERT INTO conflicts(store_id,op_id,reason,op,status,t,branch_id) VALUES(?,?,?,?,'open',?,?)");
 cf.run(A,'op-b2','سبب الكرادة',JSON.stringify({type:'sale'}),Date.now(),'b2');cf.run(A,'op-main','سبب الرئيسي',JSON.stringify({type:'sale'}),Date.now(),'main');
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,at)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__req=[];w.confirm=()=>true;w.fetch=(u,o)=>{w.__req.push(((o&&o.method)||'GET')+' '+u);return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');
  // المزامنة عند الفتح تكتب فرع المستخدم (myBr) والفروع
  await until(()=>{const st=JSON.parse(w.localStorage.getItem(C.KEY));return st.readSid===A});await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>{assert.ok(el,'nothing to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent===t);
  const text=()=>$('main').textContent;
  return {w,d,$,set,click,btn,text}};
 const ONLY='تعرض بيانات فرع الكرادة وحده.';

 // 1) الأقسام والإدارة
 let s=await screen(seedFor(m),'/app/settings');
 const nav=[...s.d.querySelectorAll('nav a')].map(a=>a.getAttribute('href'));
 for(const h of ['/app/sale','/app/inventory','/app/amanat','/app/customers','/app/reports','/app/settings'])assert.ok(nav.includes(h),'the section '+h);
 assert.ok(!nav.includes('/app/analytics'),'no analytics');
 const cards=[...s.d.querySelectorAll('main a')].map(a=>a.getAttribute('href'));
 assert.ok(cards.includes('/app/users')&&cards.includes('/app/review'),'users and review cards');
 for(const h of ['/app/wages','/app/store-settings','/app/subscription','/app/invoice-info','/app/api-keys','/app/import'])assert.ok(!cards.includes(h),'not '+h);
 assert.ok(s.text().includes('بائعو فرعك وكلمات مرورهم'),'the users card for his branch');s.w.close();

 // 2) المستخدمون
 s=await screen(seedFor(m),'/app/users');
 const rows=()=>[...s.d.querySelectorAll('section[aria-label="قائمة المستخدمين"] li')],row=n=>rows().find(li=>li.querySelector('b').textContent===n);
 assert.ok(await until(()=>rows().length===3),'his branch only');assert.deepEqual(rows().map(li=>li.querySelector('b').textContent).sort(),['سارة','سعد','كريم'].sort());
 assert.ok(s.text().includes(ONLY),'the branch sentence');
 assert.ok(s.btn('إعادة كلمة المرور',row('سعد'))&&s.btn('تعطيل',row('سعد')),'a seller of his branch: the buttons');
 assert.equal(s.btn('تغيير الاسم',row('سعد')),undefined,'no rename');
 assert.equal(row('سارة').querySelectorAll('button').length,0,'the accountant: no buttons');assert.equal(row('كريم').querySelectorAll('button').length,0,'himself: no buttons');
 assert.deepEqual([...s.$('#ur').options].map(x=>x.value),['seller'],'a seller only');
 assert.ok(s.$('#ub').disabled,'his branch, fixed');assert.deepEqual([...s.$('#ub').options].map(x=>x.value+':'+x.textContent),['b2:الكرادة']);
 assert.ok(s.text().includes('يتطلب اتصالاً بالإنترنت. تضيف بائعين في فرعك، وتعطّلهم وتعيد كلمات مرورهم.'),'the note for his role');
 s.set('#un','نور');s.set('#up','noor-pass-1');s.click(s.btn('إضافة'));assert.ok(await until(()=>row('نور')),'added');
 assert.equal(db.prepare("SELECT branch_id,role FROM users WHERE store_id=? AND name='نور'").get(A).branch_id,'b2','in his branch');
 s.click(s.btn('تعطيل',row('سعد')));assert.ok(await until(()=>/معطَّل/.test(row('سعد').textContent)),'disabled');s.w.close();
 // 3) المراجعة: تعارضات فرعه
 s=await screen(seedFor(m),'/app/review');
 assert.ok(await until(()=>s.$('#rv_c')&&s.$('#rv_c').textContent==='تعارضات المزامنة المفتوحة (لمدير الفرع)'),'his conflicts heading');
 const cfl=()=>[...s.d.querySelectorAll('[data-cf]')];
 assert.ok(await until(()=>cfl().length===1&&/سبب الكرادة/.test(cfl()[0].textContent)),'his branch conflict only');assert.ok(s.text().includes(ONLY));
 s.click(s.btn('تمت المعالجة',cfl()[0]));assert.ok(await until(()=>cfl().length===0),'resolved');
 assert.equal(db.prepare("SELECT status FROM conflicts WHERE op_id='op-b2'").get().status,'resolved');assert.equal(db.prepare("SELECT status FROM conflicts WHERE op_id='op-main'").get().status,'open');s.w.close();
 // 4) التقارير
 s=await screen(seedFor(m),'/app/reports');
 assert.ok(await until(()=>s.d.querySelector('[role=tablist]')),'the tabs');
 assert.deepEqual([...s.d.querySelectorAll('[role=tab]')].map(t=>t.textContent),['المبيعات','سجل التدقيق','مطابقة الصندوق'],'no compliance tab');
 assert.ok(s.text().includes(ONLY),'the branch sentence');await wait(200);assert.ok(!s.w.__req.some(u=>/\/goaml|\/reports\/large/.test(u)),'no compliance request');s.w.close();
 // 5) الرئيسية والخزينة
 s=await screen(seedFor(m),'/app/');assert.ok(await until(()=>s.text().includes('مبيعات اليوم (فرعك)')),'his branch sales');
 assert.ok(!s.d.querySelector('main a[href="/app/treasury"]'),'no treasury card');s.w.close();
 s=await screen(seedFor(m),'/app/customers');await wait(300);assert.ok(!s.text().includes('الزبائن للمالك ومدير الفرع والبائع.'),'the customers are his');s.w.close();
 s=await screen(seedFor(m),'/app/treasury');assert.ok(await until(()=>s.text().includes('الخزينة للمالك والمحاسب.')),'the treasury is not his');s.w.close();
 // 6) غيره: المحاسب يرى الجملة، والمالك لا، والبائع بلا التقارير
 s=await screen(seedFor(acc),'/app/reports');assert.ok(await until(()=>s.text().includes(ONLY)),'the accountant: his branch sentence');assert.ok(s.btn('الامتثال القانوني')||[...s.d.querySelectorAll('[role=tab]')].length===4,'the accountant keeps compliance');s.w.close();
 s=await screen(seedFor(o),'/app/reports');assert.ok(await until(()=>s.d.querySelector('[role=tablist]')));assert.ok(!/تعرض بيانات/.test(s.text()),'the owner: no sentence');s.w.close();
 s=await screen(seedFor(sel),'/app/reports');assert.ok(await until(()=>s.text().includes('التقارير للمالك والمحاسب ومدير الفرع.')),'the seller: not his');s.w.close();
 s=await screen(seedFor(await login('ليلى','ليلى-pass-1')),'/app/users');assert.ok(await until(()=>s.text().includes('تعرض بيانات الفرع الرئيسي وحده.')),'a main-branch manager: no doubled word');s.w.close();
 console.log('APP MANAGER OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
