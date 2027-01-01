// M3.3.2 (خطة M3.3): تفاصيل القطعة وحالتها في /app/inventory، في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: اللوحة
// (الاسم والباركود ورقم الوسمة، والحالة والوسم، والوزن والعيار والمنشأ، وتفصيل السعر من المحرك، و«لا سعر»، وتاريخ الإضافة) وإغلاقها،
// وأزرار الحالة المسموح بها وحدها، واسم الزبون إلزاماً للحجز، وأن العملية في الطابور وتحديثها المحلي مطابقان لـ setSt الحقيقي في
// القديمة، ووصولها إلى الخادم، ودون اتصال، والمحاسب بلا أي زر يغيّر شيئاً، والبائع بالأزرار.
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات القطعة',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name;
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});C.enqueue(ns,'wage.set',{origin:T,k:21,fee:5000});
 const it=(id,name,w,k,x={})=>C.enqueue(ns,'item.add',{item:{id,name,w,k,origin:T,stamped:true,status:'جديد',note:'',...x}});
 it('itm-001','قلادة سلسلة فينيسي',18.4,21,{barcode:'GD3A91F0'});it('itm-002','سوار مخرّم',12,21);it('itm-003','طقم عرس',46.3,21);
 it('itm-004','حلق صغير',2.5,9,{stamped:false});it('itm-005','خاتم للمقارنة',4.6,21);
 C.enqueue(ns,'item.stamp',{item_id:'itm-001',stamp_no:'004182'});
 C.enqueue(ns,'scrap.buy',{w:3,k:21,price:110000,pay:'cash',received:true,customer:{name:'زبون'}});
 C.enqueue(ns,'amanah.add',{customer:'أبو حسن',w:7,k:21,due:'2030-01-01',reason:'فحص',name:'سلسلة للفحص'});
 const pr=await C.pushAll(ns,napi);assert.equal(pr.applied,10,JSON.stringify(pr));
 const srvItem=async id=>(await call('GET','/state',null,r.token)).items.find(i=>i.id===id);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,off=false)=>{
  const html=(await (await fetch(base+'/app/inventory')).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+'/app/inventory',runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const name=id=>d.querySelector(`tr[data-id="${id}"] button`);
  const panel=()=>$('[role=dialog]');
  const leaves=el=>{const tw=d.createTreeWalker(el,4),out=[];while(tw.nextNode()){const t=tw.currentNode.textContent.trim();if(t)out.push(t)}return out};
  const pbtn=t=>panel()&&[...panel().querySelectorAll('button')].find(b=>b.textContent===t);
  const pbtns=()=>panel()?[...panel().querySelectorAll('button')].map(b=>b.textContent).filter(t=>t!=='×'):[];
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const status=id=>leaves(d.querySelector(`tr[data-id="${id}"]`).querySelectorAll('td')[4]).join(' ');
  return {w,d,$,set,click,press,name,panel,leaves,pbtn,pbtns,stored,status}};

 // 1) اللوحة: كل ما في itemModal، بأرقام المحرك
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.name('itm-001')),'the list');
 await s.press(s.name('itm-001'));assert.ok(await until(()=>s.panel()),'the panel opens');assert.equal(s.name('itm-001').getAttribute('aria-expanded'),'true');
 const pt=s.leaves(s.panel()).join(' | ');
 const tx=s.panel().textContent;assert.ok(tx.includes('GD3A91F0 · وسمة 004182'),'the barcode and tag number');
 for(const part of ['قلادة سلسلة فينيسي','جديد','موسومة ✓','الوزن | 18.4 غ · 3.68 مثقال','العيار / المنشأ | 21 · '+T,'معدن | 2,226,400','مصنعية | 18,400','وسم | 2,000','السعر المتوقع | 2,246,800'])assert.ok(pt.includes(part),part+' in: '+pt);
 assert.ok(/أُضيفت \d\d\/\d\d\/\d{4}/.test(tx),'the date added');assert.ok(!/وُسمت/.test(pt),'no tagging date: the server keeps none');
 assert.deepEqual(s.pbtns(),['بيع هذه القطعة','حجز لزبون','إرسال للورشة'],'a new item: sell (since M3.4.5), reserve or workshop, and nothing else');
 await s.press(s.$('[aria-label="إغلاق"]'));assert.ok(await until(()=>!s.panel()),'closed with ×');
 await s.press(s.name('itm-001'));assert.ok(await until(()=>s.panel()),'opens again');await s.press(s.name('itm-001'));assert.ok(await until(()=>!s.panel()&&s.name('itm-001').getAttribute('aria-expanded')==='false'),'its name again closes it');
 await s.press(s.name('itm-004'));assert.ok(await until(()=>s.panel()&&/حلق صغير/.test(s.panel().textContent)));
 assert.ok(/لا سعر لعيار 9/.test(s.panel().textContent)&&/غير موسومة ⚠/.test(s.panel().textContent),'no price, unstamped');
 s.w.document.dispatchEvent(new s.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.ok(await until(()=>!s.panel()),'closed with Escape');
 const scrap=s.stored().items.find(i=>i.status==='كسر'),am=s.stored().items.find(i=>i.status==='أمانة');
 await s.press(s.name(scrap.id));assert.ok(await until(()=>s.panel()));assert.deepEqual(s.pbtns(),[],'scrap: no status buttons');
 await s.press(s.name(am.id));assert.ok(await until(()=>s.panel()&&/أمانة لدى الزبون أبو حسن/.test(s.panel().textContent)));assert.deepEqual(s.pbtns(),[],'an amanah: none');
 // 2) الحجز: الاسم إلزامي، ثم العملية والتحديث المحلي، ثم الخادم
 await s.press(s.name('itm-002'));assert.ok(await until(()=>s.panel()&&/سوار مخرّم/.test(s.panel().textContent)));
 const before=s.stored().outbox.length;await s.press(s.pbtn('حجز لزبون'));assert.ok(await until(()=>/اكتب اسم الزبون/.test(s.panel().textContent)),'the name is required');
 assert.equal(s.stored().outbox.length,before,'nothing queued');
 s.w.__off=true;s.set('#ip_c','  أم علي ');await s.press(s.pbtn('حجز لزبون'));
 assert.ok(await until(()=>/حُجزت القطعة لـ أم علي/.test(s.panel().textContent)),'reserved');
 const op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload],['item.setstatus',{item_id:'itm-002',status:'محجوزة',note:'أم علي'}]);
 assert.deepEqual(s.stored().auL[0].det,'سوار مخرّم: جديد ← محجوزة · أم علي');
 assert.ok(await until(()=>s.status('itm-002')==='محجوزة'),'the table shows it at once, offline');assert.deepEqual(s.pbtns(),['إلغاء الحجز']);
 assert.ok(/محجوزة · أم علي/.test(s.panel().textContent));
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'sent when back online');
 assert.deepEqual([(await srvItem('itm-002')).status,(await srvItem('itm-002')).note],['محجوزة','أم علي'],'the server has it');
 s.w.__off=true;await s.press(s.pbtn('إلغاء الحجز'));assert.ok(await until(()=>s.status('itm-002')===''&&s.stored().items.find(i=>i.id==='itm-002').status==='جديد'&&/أُلغي الحجز/.test(s.panel().textContent)));
 assert.deepEqual(s.stored().outbox.at(-1).payload,{item_id:'itm-002',status:'جديد',note:''},'as setSt: no note back to new');assert.equal(s.stored().auL[0].det,'سوار مخرّم: محجوزة ← جديد');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));
 assert.ok(await until(async()=>(await srvItem('itm-002')).status==='جديد'&&(await srvItem('itm-002')).note===''),'cancelled on the server, note cleared');
 // 3) الورشة ذهاباً وإياباً
 await s.press(s.name('itm-003'));assert.ok(await until(()=>s.panel()&&/طقم عرس/.test(s.panel().textContent)));
 await s.press(s.pbtn('إرسال للورشة'));assert.ok(await until(()=>s.status('itm-003')==='عند الورشة'&&/أُرسلت القطعة للورشة/.test(s.panel().textContent)));
 assert.deepEqual(s.pbtns(),['عودة من الورشة']);assert.ok(await until(async()=>(await srvItem('itm-003')).status==='عند الورشة'));
 await s.press(s.pbtn('عودة من الورشة'));assert.ok(await until(()=>s.status('itm-003')===''&&s.stored().items.find(i=>i.id==='itm-003').status==='جديد'&&/عادت القطعة من الورشة/.test(s.panel().textContent)));
 assert.ok(await until(async()=>(await srvItem('itm-003')).status==='جديد'));
 const mine=JSON.parse(s.w.localStorage.getItem(C.KEY));s.w.close();
 // 4) مطابقة setSt الحقيقي في القديمة: العملية والوصف والتحديث المحلي
 const old=new JSDOM(OLDUI.oldIndex(),{url:base+'/',runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=()=>Promise.reject(new TypeError('offline'));w.localStorage.setItem(C.KEY,seedFor(r))}});
 await wait(300);old.window.eval(`D.items=${JSON.stringify(mine.items)};D.outbox=[];D.auL=[];sim=true`);
 old.window.eval("setSt('itm-005','محجوزة','  أم علي ')");const od=JSON.parse(old.window.eval('JSON.stringify(D)'));old.window.close();
 s=await screen(seedFor(r),true);s.w.eval(`(()=>{const x=JSON.parse(localStorage.getItem(${JSON.stringify(C.KEY)}));x.items=${JSON.stringify(mine.items)};x.outbox=[];x.auL=[];localStorage.setItem(${JSON.stringify(C.KEY)},JSON.stringify(x));dispatchEvent(new Event('dhahab:store'))})()`);
 assert.ok(await until(()=>s.name('itm-005')));await s.press(s.name('itm-005'));assert.ok(await until(()=>s.pbtn('حجز لزبون')));s.set('#ip_c','  أم علي ');await s.press(s.pbtn('حجز لزبون'));
 assert.ok(await until(()=>s.stored().outbox.length===1));const nd=s.stored();
 assert.deepEqual(nd.outbox.map(o=>[o.type,o.payload]),od.outbox.map(o=>[o.type,o.payload]),'the same operation as setSt');
 assert.deepEqual(nd.auL.map(a=>[a.type,a.det]),od.auL.map(a=>[a.type,a.det]),'the same device log line');
 assert.deepEqual(nd.items.find(i=>i.id==='itm-005'),od.items.find(i=>i.id==='itm-005'),'the same item, locally');s.w.close();
 // 5) الأدوار: المحاسب بلا أي زر يغيّر شيئاً، والبائع بالأزرار
 s=await screen(seedFor(ac));assert.ok(await until(()=>s.name('itm-001')));
 for(const id of ['itm-001','itm-002','itm-003']){await s.press(s.name(id));assert.ok(await until(()=>s.panel()&&s.panel().querySelector('h2').textContent===(mine.items.find(i=>i.id===id)||{}).name));assert.deepEqual(s.pbtns(),[],'the accountant: no button on '+id);assert.equal(s.panel().querySelector('input'),null)}
 s.w.close();
 s=await screen(seedFor(sl));assert.ok(await until(()=>s.name('itm-001')));await s.press(s.name('itm-001'));assert.ok(await until(()=>s.pbtn('حجز لزبون')),'the seller can reserve');s.w.close();
 srv.close();console.log('app-item OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
