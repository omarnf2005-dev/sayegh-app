// M3.4c.3 (docs/migration-plan.md «M3.4c: PR plan»، القراران 7 و8، موافقة المالك الصريحة 2026-12-24): طباعة الملصقات في jsdom على الخادم
// الحقيقي، من نسخة الاختبار web/dist-e2e/. يثبت: والملصقات معطّلة لا خانة ولا زر في المخزون ولا في تفاصيل القطعة ولا بعد الإضافة،
// وصفحة الطباعة بلا شيء تطبعه تقول ذلك، وإن عُطّلت وهي مفتوحة لا تطبع. ومفعّلة: «طباعة ملصق» في تفاصيل القطعة يفتح صفحة الطباعة بملصق واحد، و@page بمقاس الملصق، والنسخة
// المطبوعة تحت body خارج #root، والرمز ووحداته ونقاطه وموضعه بالإزاحة كما plan() وplace() في sheet.ts، ونص الباركود والوزن والعيار واسم
// المتجر، وprint() مستدعاة، ثم label.printed في الطابور دون اتصال ووصوله إلى الخادم، و«إعادة طباعة الملصق» بعدد مراتها. و«طباعة غير
// المطبوعة» بعددها، وما يُطبع QR وسببه وما لا ملصق له قبل الطباعة، ثم لا يبقى منها إلا ما لا ملصق له. و«طباعة المحددة»، و«طباعة ملصقها»
// بعد الإضافة، والبائع يطبع، والمحاسب لا خانة له ولا زر، والملصق التجريبي من الإعداد لا يُسجَّل.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts');
const S=require('../web/src/labels/sizes.ts'),P=require('../web/src/labels/sheet.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
// L16: jsdom 31 has constructed style sheets, so the page takes the browser's way (adoptedStyleSheets) and no <style> element
const mm=(s,v)=>{const i=s.w.document.createElement('i');i.style.left=v;return i.style.left}; // a length as the DOM writes it back
const printCss=s=>{const el=s.sheet().querySelector('style');return el?el.textContent:[...s.w.document.adoptedStyleSheets].flatMap(x=>[...x.cssRules].map(r=>r.cssText)).join('\n')};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الملصقات',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name;
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});
 const it=(id,name,w,x={})=>C.enqueue(ns,'item.add',{item:{id,name,w,k:21,origin:T,stamped:true,status:'جديد',note:'',...x}});
 const LONG='X'.repeat(300);
 it('itm-001','قلادة فينيسي',18.4,{barcode:'GD3A91F0'});it('itm-002','سوار مخرّم',12);it('itm-003','خاتم عربي',4.6,{barcode:'ذهب-٣'});
 it('itm-004','طقم برمز طويل',46.3,{barcode:LONG});it('itm-005','حلق صغير',2.5);
 let pr=await C.pushAll(ns,napi);assert.equal(pr.applied,6,JSON.stringify(pr));
 const lbl=async()=>(await call('GET','/labels',null,r.token));
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const quiet=new VirtualConsole();quiet.on('jsdomError',e=>{if(!/Could not parse CSS stylesheet/.test(e.message))console.error(e)});
 const screen=async(seed,at='/app/inventory')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:quiet,beforeParse(w){
   w.__off=false;w.__printed=0;w.print=()=>{w.__printed++};w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const set=(q,v)=>{const el=$(q);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent===t);
  const name=id=>d.querySelector(`tr[data-id="${id}"] td button`);
  const panel=()=>$('[role=dialog]');
  const boxes=()=>[...d.querySelectorAll('input[type=checkbox][aria-label$="للطباعة"]')];
  const sheet=()=>d.querySelector('body > .lbl-sheet');
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY)),lab=()=>JSON.parse(w.localStorage.getItem('dhahab_labels_v1')||'null');
  const alerts=()=>[...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent);
  const path=()=>w.location.pathname;
  return {w,d,$,click,press,set,btn,name,panel,boxes,sheet,stored,lab,alerts,path};
 };
 const item=id=>(C.load(ns).items||[]).find(i=>i.id===id);

 // 1) معطّلة: لا خانة ولا زر في أي مكان، وصفحة الطباعة لا تطبع شيئاً
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.name('itm-001')&&s.lab()),'the list, and the labels read');
 assert.equal(s.lab().settings.on,false);
 assert.equal(s.boxes().length,0,'no check boxes');assert.equal(s.$('[aria-label="طباعة الملصقات"]'),null,'no print buttons');
 await s.press(s.name('itm-001'));assert.ok(await until(()=>s.panel()));assert.equal(s.$('#ip_lbl'),null,'no label button in the item');
 await s.press(s.btn('+ إضافة قطعة'));assert.ok(await until(()=>s.$('#ai_w')));s.set('#ai_w','3');await s.press(s.btn('حفظ القطعة'));
 assert.ok(await until(()=>s.alerts().some(a=>/تمت إضافة القطعة/.test(a))));assert.equal(s.$('#inv_lbl_new'),null,'no print after adding');
 const added0=s.stored().outbox.find(o=>o.type==='item.add').payload.item.id;
 assert.ok(await until(()=>s.stored().outbox.length===0),'sent');s.w.close();
 s=await screen(seedFor(r),'/app/labels/print');assert.ok(await until(()=>/لا ملصقات للطباعة الآن/.test(s.$('main').textContent)),'nothing to print');
 assert.equal(s.sheet(),null);s.w.close();

 // المالك يفعّلها: 40×25، تلقائي، 203، إزاحة 0.5 ملم
 C.enqueue(ns,'labels.set',{on:1,size:'40x25',code:'auto',dpi:203,dx:5});pr=await C.pushAll(ns,napi);assert.equal(pr.applied,1);
 await C.pullState(ns,napi);
 const X={on:true,size:'40x25',code:'auto',dpi:203,dx:5},Z=S.sizeOf('40x25');

 // 2) قطعة واحدة من تفاصيلها: الصفحة والملصق كما sheet.ts، ثم print() وlabel.printed دون اتصال، ثم الخادم
 s=await screen(seedFor(r));assert.ok(await until(()=>s.lab()&&s.lab().settings.on&&s.boxes().length),'check boxes once on');
 await s.press(s.name('itm-001'));assert.ok(await until(()=>s.$('#ip_lbl')));assert.equal(s.$('#ip_lbl').textContent,'طباعة ملصق');
 await s.press(s.$('#ip_lbl'));assert.ok(await until(()=>s.path()==='/app/labels/print'&&s.sheet()),'the print page');
 const st=printCss(s);assert.match(st,/@page \{ size: 40mm 25mm; margin: 0(px)?; \}/,'the page is the label (a constructed sheet writes 0 back as 0px)');
 assert.ok(st.includes('#root { display: none !important; }')&&st.includes('.lbl:not(:last-child) { break-after: page; }'),'one label a page, nothing of the shell');
 assert.ok(!s.$('#root').contains(s.sheet()),'printed outside #root');
 let L=[...s.sheet().querySelectorAll('.lbl')];assert.equal(L.length,1,'one label');
 const one=P.plan([item('itm-001')],Z,X).print[0],svg=L[0].querySelector('svg'),box=P.place(one.fit,Z,203,5);
 assert.deepEqual([one.fit.kind,svg.dataset.sym,svg.dataset.dots,svg.dataset.modules],['code128','code128','2',String(one.fit.modules.length+20)],'Code128 at two dots');
 assert.deepEqual([svg.getAttribute('width'),svg.style.left,svg.style.top,svg.getAttribute('shape-rendering')],[one.fit.widthMm+'mm',mm(s,box.x+'mm'),mm(s,box.y+'mm'),'crispEdges'],'its place, moved by label_dx');
 assert.equal(svg.querySelectorAll('rect').length,P.bars(one.fit.modules).length);
 assert.deepEqual([L[0].style.width,L[0].style.height],['40mm','25mm']);
 assert.ok(/GD3A91F0/.test(L[0].textContent)&&/18\.4 غ · عيار 21/.test(L[0].textContent)&&/مجوهرات الملصقات/.test(L[0].textContent),'barcode, weight, karat, store');
 assert.equal(s.$('main').querySelectorAll('.lbl').length,1,'and its preview');
 // تُعطَّل على جهاز آخر وهذه الصفحة مفتوحة: لا طباعة
 s.w.__off=true;await wait(400);// فلا تكتب قراءة جارية فوقه
 const keep=s.w.localStorage.getItem('dhahab_labels_v1'),off=JSON.parse(keep);off.settings.on=false;s.w.localStorage.setItem('dhahab_labels_v1',JSON.stringify(off));s.w.dispatchEvent(new s.w.Event('dhahab:store'));
 assert.ok(await until(()=>/ملصقات الباركود معطّلة لهذا المتجر/.test(s.$('main').textContent)&&!s.sheet()&&!s.btn('طباعة الملصق')),'off: nothing to print');
 s.w.localStorage.setItem('dhahab_labels_v1',keep);s.w.dispatchEvent(new s.w.Event('dhahab:store'));assert.ok(await until(()=>s.sheet()&&s.btn('طباعة الملصق')));
 s.w.__off=true;await s.press(s.btn('طباعة الملصق'));assert.ok(await until(()=>s.alerts().includes('سُجّلت طباعة الملصق')));
 assert.equal(s.w.__printed,1,'print() called');
 // ضغطة ثانية بعد التسجيل لا تطبع ولا تضاعف العدّ (مراجعة المنسّق على #243)
 assert.equal(s.btn('طباعة الملصق').disabled,true,'the button is off once recorded');s.btn('طباعة الملصق').disabled=false;await s.press(s.btn('طباعة الملصق'));await wait(100);
 assert.equal(s.w.__printed,1,'not printed again');
 let ops=s.stored().outbox.filter(o=>o.type==='label.printed');assert.deepEqual(ops.map(o=>o.payload),[{item_ids:['itm-001']}],'queued offline');
 assert.equal(s.stored().auL[0].det,'قلادة فينيسي · GD3A91F0');
 await s.press(s.btn('رجوع'));assert.ok(await until(()=>s.path()==='/app/inventory'&&s.name('itm-001')));
 await s.press(s.name('itm-001'));assert.ok(await until(()=>s.$('#ip_lbl')&&s.$('#ip_lbl').textContent==='إعادة طباعة الملصق'),'reprint, still offline (the queue)');
 assert.ok(s.stored().outbox.some(o=>o.type==='label.printed'),'not sent yet');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'sent');
 let srvL=(await lbl()).printed;assert.deepEqual(srvL.map(x=>[x.item_id,x.n,x.by]),[['itm-001',1,'أحمد']],'the server has it');
 assert.ok(/طُبع ملصقها مرة واحدة، آخرها \d\d\/\d\d\/\d{4}/.test(s.panel().textContent));
 await s.press(s.$('#ip_lbl'));assert.ok(await until(()=>s.sheet()));await s.press(s.btn('طباعة الملصق'));
 assert.ok(await until(()=>s.stored().outbox.length===0&&s.w.__printed===2));
 assert.ok(await until(async()=>(await lbl()).printed.find(x=>x.item_id==='itm-001').n===2),'printed twice');
 await s.press(s.btn('رجوع'));assert.ok(await until(()=>s.name('itm-001')));await s.press(s.name('itm-001'));assert.ok(await until(()=>/طُبع ملصقها مرتين/.test(s.panel().textContent)));

 // 3) غير المطبوعة: العدد، وما يُطبع QR وسببه، وما لا ملصق له، ثم لا يبقى منها إلا هو
 const all=s.stored().items.map(i=>i.id),un=all.filter(id=>id!=='itm-001');
 assert.ok(await until(()=>s.$('#inv_lbl_un').textContent===`طباعة غير المطبوعة (${un.length})`),s.$('#inv_lbl_un').textContent);
 await s.press(s.$('#inv_lbl_un'));assert.ok(await until(()=>s.sheet()));
 const pl=P.plan(un.map(item),Z,X);
 assert.deepEqual(pl.none.map(i=>i.id),['itm-004']);// والقطعة المضافة في الخطوة 1 باركودها من معرّف عشوائي (GD وأول ثمانية)، فقد يتّسع Code128 أو لا: تُستثنى هنا، وموضعها في plan() يُفحص أدناه
 assert.deepEqual(pl.qr.filter(p=>p.item.id!==added0).map(p=>[p.item.id,p.fit.why]).sort(),[['itm-002','too_wide'],['itm-003','not_ascii'],['itm-005','too_wide']]);
 assert.ok(pl.print.some(p=>p.item.id===added0),'the added piece is printed, as Code128 or QR');
 const al=s.alerts().join(' | ');
 assert.ok(al.includes(S.WHY.too_wide+': ')&&al.includes('سوار مخرّم')&&al.includes(S.WHY.not_ascii+': خاتم عربي ذهب-٣')&&al.includes(S.WHY.too_long+': طقم برمز طويل'),al);
 L=[...s.sheet().querySelectorAll('.lbl')];assert.deepEqual(L.map(x=>x.dataset.id),pl.print.map(p=>p.item.id),'the labels, and none for the long barcode');
 assert.deepEqual(L.map(x=>[x.querySelector('svg').dataset.sym,x.querySelector('svg').dataset.dots]),pl.print.map(p=>[p.fit.kind,String(p.fit.dots)]),'each symbol as plan()');
 const q=pl.print.find(p=>p.fit.kind==='qr'),qs=s.sheet().querySelector(`.lbl[data-id="${q.item.id}"] svg`),qb=P.place(q.fit,Z,203,5);
 assert.deepEqual([qs.getAttribute('width'),qs.getAttribute('height'),qs.style.left,qs.style.top],[q.fit.sideMm+'mm',q.fit.sideMm+'mm',mm(s,qb.x+'mm'),mm(s,qb.y+'mm')],'QR square in its place');
 await s.press(s.btn(`طباعة ${pl.print.length} من الملصقات`));assert.ok(await until(()=>s.alerts().includes(`سُجّلت طباعة ${pl.print.length} من الملصقات`)));
 ops=s.stored().outbox.filter(o=>o.type==='label.printed');assert.deepEqual(ops.map(o=>o.payload.item_ids.sort()),[pl.print.map(p=>p.item.id).sort()],'one batch, no long barcode');
 assert.equal(s.stored().auL[0].det,`${pl.print.length} ملصقاً`);
 assert.ok(await until(()=>s.stored().outbox.length===0));await s.press(s.btn('رجوع'));
 assert.ok(await until(()=>s.$('#inv_lbl_un')&&s.$('#inv_lbl_un').textContent==='طباعة غير المطبوعة (1)'),'only the long barcode is left');
 srvL=(await lbl()).printed;assert.deepEqual(srvL.map(x=>x.item_id).sort(),all.filter(id=>id!=='itm-004').sort());

 // 4) المحددة
 assert.equal(s.$('#inv_lbl_sel').disabled,true,'nothing picked');
 await s.press(s.$('[aria-label="تحديد سوار مخرّم للطباعة"]'));await s.press(s.$('[aria-label="تحديد حلق صغير للطباعة"]'));
 assert.ok(await until(()=>s.$('#inv_lbl_sel').textContent==='طباعة المحددة (2)'&&!s.$('#inv_lbl_sel').disabled));
 await s.press(s.$('#inv_lbl_sel'));assert.ok(await until(()=>s.sheet()));
 assert.deepEqual([...s.sheet().querySelectorAll('.lbl')].map(x=>x.dataset.id),['itm-002','itm-005']);
 await s.press(s.btn('رجوع'));

 // 5) بعد الإضافة
 assert.ok(await until(()=>s.btn('+ إضافة قطعة')));await s.press(s.btn('+ إضافة قطعة'));assert.ok(await until(()=>s.$('#ai_w')));
 s.set('#ai_w','7.25');await s.press(s.btn('حفظ القطعة'));assert.ok(await until(()=>s.$('#inv_lbl_new')),'print its label after adding');
 const nid=s.stored().outbox.find(o=>o.type==='item.add').payload.item.id;
 await s.press(s.$('#inv_lbl_new'));assert.ok(await until(()=>s.sheet()));
 L=[...s.sheet().querySelectorAll('.lbl')];assert.deepEqual(L.map(x=>x.dataset.id),[nid]);assert.ok(/7\.25 غ · عيار 21/.test(L[0].textContent)&&L[0].textContent.includes('GD'+nid.slice(0,8)));
 s.w.close();

 // 6) البائع يطبع، والمحاسب لا خانة له ولا زر
 s=await screen(seedFor(se));assert.ok(await until(()=>s.lab()&&s.lab().settings.on&&s.boxes().length),'the seller picks');
 await s.press(s.name('itm-005'));assert.ok(await until(()=>s.$('#ip_lbl')));await s.press(s.$('#ip_lbl'));assert.ok(await until(()=>s.sheet()));
 await s.press(s.btn('طباعة الملصق'));assert.ok(await until(()=>s.stored().outbox.length===0&&s.w.__printed===1));
 assert.ok(await until(async()=>(await lbl()).printed.find(x=>x.item_id==='itm-005').by==='علي'),'the seller printed it');s.w.close();
 s=await screen(seedFor(ac));assert.ok(await until(()=>s.name('itm-001')&&s.lab()&&s.lab().settings.on));await wait(200);
 assert.equal(s.boxes().length,0,'the accountant: no boxes');assert.equal(s.$('[aria-label="طباعة الملصقات"]'),null);
 await s.press(s.name('itm-001'));assert.ok(await until(()=>s.panel()));assert.equal(s.$('#ip_lbl'),null,'nor the item button');s.w.close();

 // 7) الملصق التجريبي من الإعداد: بالإعداد المحفوظ، ولا يُسجَّل
 s=await screen(seedFor(r),'/app/store-settings');assert.ok(await until(()=>s.$('#lb_test')));
 await s.press(s.$('#lb_test'));assert.ok(await until(()=>s.sheet()&&/ملصق تجريبي/.test(s.$('h1').textContent)));
 L=[...s.sheet().querySelectorAll('.lbl')];assert.equal(L.length,1);assert.ok(L[0].textContent.includes(P.SAMPLE.barcode));
 s.w.__off=true;await wait(300);const n0=s.stored().auL.length;await s.press(s.btn('طباعة الملصق'));assert.equal(s.w.__printed,1);await wait(100);
 assert.deepEqual([s.stored().outbox.filter(o=>o.type==='label.printed').length,s.stored().auL.length],[0,n0],'the sample records nothing');s.w.__off=false;
 await s.press(s.btn('رجوع'));assert.ok(await until(()=>s.path()==='/app/store-settings'));s.w.close();
 assert.ok(added0);
 srv.close();console.log('app-labels-print OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
