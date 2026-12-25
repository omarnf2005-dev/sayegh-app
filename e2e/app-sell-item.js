// M3.4.5 (خطة M3.4): الروابط. «بيع هذه القطعة» في تفاصيل القطعة بالمخزون /app/inventory في jsdom على الخادم الحقيقي من نسخة الاختبار
// web/dist-e2e/. يثبت: الزر لغير المحاسب وللقطعة الجديدة وحدها (لا للمحجوزة ولا لعند الورشة ولا للكسر ولا للأمانة)، وأنه يضيف القطعة إلى
// السلة مرة واحدة ويفتح شاشة البيع، وأن إضافة قطعة ثانية ترفع تأكيد القبض كما pick، وأن البيع يتم منها؛ ورابط «جرّب الشاشة الجديدة» في
// البيع والاستبدال والفواتير بالقديمة (لا في الخطوة الثانية من استبدالها، لأن سلتها لا تنتقل).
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الروابط',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name;
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});
 const it=(id,name,x={})=>C.enqueue(ns,'item.add',{item:{id,name,w:4,k:21,origin:T,stamped:true,status:'جديد',note:'',...x}});
 it('lnk-new1','خاتم للبيع');it('lnk-new2','سوار للبيع');it('lnk-uns','دبلة للفحص',{stamped:false});it('lnk-new5','سوار ثالث');it('lnk-held','حلق محجوز',{status:'محجوزة',note:'أم علي'});it('lnk-wk','قلادة عند الورشة',{status:'عند الورشة'});
 const ks=C.enqueue(ns,'scrap.buy',{w:3,k:21,price:110000,received:true});
 C.enqueue(ns,'amanah.add',{customer:'أبو حسن',w:7,k:21,due:'2030-01-01',reason:'فحص',name:'سلسلة للفحص'});
 const pr=await C.pushAll(ns,napi);assert.equal(pr.applied,9,JSON.stringify(pr));
 const am=(await call('GET','/state',null,r.token)).items.find(i=>i.name==='سلسلة للفحص');assert.ok(am,'the amanah item');
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(seed,at='/app/inventory')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=false;w.print=()=>{};w.open=()=>null;w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const panel=()=>$('[role=dialog]'),pbtn=t=>panel()&&[...panel().querySelectorAll('button')].find(b=>b.textContent===t);
  const name=id=>d.querySelector(`tr[data-id="${id}"] button`);
  const openItem=async id=>{assert.ok(await until(()=>name(id)),'the row '+id);await press(name(id));assert.ok(await until(()=>panel()&&d.querySelector(`tr[data-id="${id}"] button`).getAttribute('aria-expanded')==='true'))};
  const toInventory=async()=>{await press([...d.querySelectorAll('a')].find(a=>a.textContent==='المخزون'));assert.ok(await until(()=>w.location.pathname==='/app/inventory'&&$('h1').textContent==='المخزون'))};
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,click,press,panel,pbtn,name,openItem,toInventory,stored,lines:()=>[...d.querySelectorAll('[data-line]')].map(x=>x.dataset.line),text:()=>$('main').textContent}};

 // 1) الزر للقطعة الجديدة وحدها
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.name('lnk-new1')));
 for(const id of ['lnk-held','lnk-wk','ks-'+ks.op_id,am.id]){await s.openItem(id);assert.equal(s.pbtn('بيع هذه القطعة'),undefined,'no sale for '+id);await s.press(s.name(id));assert.ok(await until(()=>!s.panel()))}
 // ولا لقطعة مباعة أو بمنشأ «كسر» إن وُجدت في التخزين (من جهاز آخر أو قبل القراءة)
 {s.w.__off=true;const x=s.stored(),base1=x.items.find(i=>i.id==='lnk-new1');x.items.push({...base1,id:'lnk-sold',name:'مباعة',barcode:'SOLD1',status:'مباع'},{...base1,id:'lnk-ksorg',name:'منشأ كسر',barcode:'KSO1',origin:'كسر'});
  s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))}
 for(const id of ['lnk-sold','lnk-ksorg']){await s.openItem(id);assert.equal(s.pbtn('بيع هذه القطعة'),undefined,'no sale for '+id);await s.press(s.name(id));assert.ok(await until(()=>!s.panel()))}
 s.w.close();s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.name('lnk-new1')));
 // 2) يضيفها إلى السلة ويفتح البيع، مرة واحدة
 await s.openItem('lnk-new1');await s.press(s.pbtn('بيع هذه القطعة'));
 assert.ok(await until(()=>s.w.location.pathname==='/app/sale'&&s.$('h1').textContent==='بيع جديد'),'the sale screen');assert.deepEqual(s.lines(),['lnk-new1'],'in the invoice');
 const box=()=>s.$('main input[type=checkbox]');s.click(box());assert.ok(await until(()=>box().checked),'received');
 await s.toInventory();await s.openItem('lnk-new1');await s.press(s.pbtn('بيع هذه القطعة'));assert.ok(await until(()=>s.w.location.pathname==='/app/sale'));
 assert.deepEqual(s.lines(),['lnk-new1'],'once, not twice');assert.equal(box().checked,true,'the same amount: the confirmation stays');
 await s.toInventory();await s.openItem('lnk-new2');await s.press(s.pbtn('بيع هذه القطعة'));assert.ok(await until(()=>s.w.location.pathname==='/app/sale'&&s.lines().length===2));
 assert.deepEqual(s.lines(),['lnk-new1','lnk-new2']);assert.equal(box().checked,false,'a new amount clears the confirmation, as pick');
 // 3) والبيع منها
 s.click(box());const sellBtn=()=>[...s.d.querySelectorAll('main button')].find(b=>b.textContent.trim()==='إتمام البيع');assert.ok(await until(()=>!sellBtn().disabled));await s.press(sellBtn());
 assert.ok(await until(()=>/فاتورة بيع/.test(s.text())),'the receipt');assert.ok(await until(()=>s.stored().outbox.length===0));
 assert.ok(await until(async()=>(await call('GET','/invoices?op=1',null,r.token)).rows.some(v=>v.type==='sale'&&v.lines.length===2)),'sold on the server');s.w.close();
 // القطعة الجديدة غير الموسومة (موافقة المالك الصريحة 2026-12-24): تنبيه في الفاتورة، وتأكيد صريح قبل «إتمام البيع» يُرفع حين تتغيّر القطع،
 // ثم يتم البيع رغم أنها غير موسومة، ويُسجَّل attempt.log من نوع unstamped قبل البيع، والخادم لا يرفض، ورسم الوسم في سعرها كأي قطعة
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.name('lnk-uns')));await s.openItem('lnk-uns');assert.ok(/غير موسومة/.test(s.panel().textContent));
 await s.press(s.pbtn('بيع هذه القطعة'));assert.ok(await until(()=>s.w.location.pathname==='/app/sale'&&s.lines().length===1));
 assert.ok(/هذه القطعة غير موسومة\. يجب وسمها قبل عرضها للبيع/.test(s.$('[data-line="lnk-uns"]').textContent),'the warning in the invoice');
 const us=()=>s.$('#sl_us'),ok=()=>[...s.d.querySelectorAll('main input[type=checkbox]')].find(x=>x.id!=='sl_us');
 assert.ok(us()&&/أؤكد بيع قطعة غير موسومة رغم ذلك/.test(us().closest('label').textContent),'the confirmation');
 s.click(ok());assert.ok(await until(()=>ok().checked));assert.equal(sellBtn().disabled,true,'received is not enough');assert.equal(s.$('#sl_why').textContent,'أكّد بيع القطع غير الموسومة أولاً');
 s.click(us());assert.ok(await until(()=>us().checked&&!sellBtn().disabled),'confirmed: the sale can go');
 await s.toInventory();await s.openItem('lnk-new5');await s.press(s.pbtn('بيع هذه القطعة'));assert.ok(await until(()=>s.w.location.pathname==='/app/sale'&&s.lines().length===2));
 assert.equal(us().checked,false,'another piece clears the confirmation');s.click(us());assert.ok(await until(()=>us().checked));
 await s.press(s.$('[aria-label="إزالة سوار ثالث"]'));assert.ok(await until(()=>s.lines().length===1));assert.equal(us().checked,false,'and so does removing one');
 s.click(us());s.click(ok());assert.ok(await until(()=>!sellBtn().disabled));s.w.__off=true;await s.press(sellBtn());assert.ok(await until(()=>/فاتورة بيع/.test(s.text())));
 const q=s.stored().outbox.slice(-2);assert.deepEqual(q.map(o=>[o.type,o.payload.kind||'']),[['attempt.log','unstamped'],['sale','']],'logged before the sale');
 assert.match(q[0].payload.detail,/^دبلة للفحص · [\d,]+ د\.ع · بيعت رغم أنها غير موسومة$/);assert.equal(s.stored().auL[1].type,'تنبيه وسم');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'both applied');
 {const v=(await call('GET','/invoices?op=1',null,r.token)).rows.find(x=>x.lines.some(l=>l.item.id==='lnk-uns'));assert.ok(v,'sold on the server');
  const l=v.lines[0];assert.deepEqual([l.item.stamped,l.stamp],[false,(await call('GET','/state',null,r.token)).store.stamp_fee],'the stamping fee, as any piece');
  const au=(await call('GET','/audit?type='+encodeURIComponent('تنبيه وسم'),null,r.token)).rows;assert.ok(au.some(a=>/بيع قطعة غير موسومة · دبلة للفحص/.test(a.det)),'in the audit log, as «تنبيه وسم»')}
 s.w.close();
 // 4) البائع نعم، والمحاسب لا
 s=await screen(seedFor(se));assert.ok(await until(()=>s.stored().readSid===A));await s.openItem('lnk-held');assert.equal(s.pbtn('بيع هذه القطعة'),undefined);s.w.close();
 C.enqueue(ns,'item.add',{item:{id:'lnk-new3',name:'دبلة',w:3,k:21,origin:T,stamped:true,status:'جديد',note:''}});await C.pushAll(ns,napi);
 s=await screen(seedFor(se));assert.ok(await until(()=>s.stored().readSid===A&&s.name('lnk-new3')));await s.openItem('lnk-new3');assert.ok(s.pbtn('بيع هذه القطعة'),'the seller sells');s.w.close();
 s=await screen(seedFor(ac));assert.ok(await until(()=>s.stored().readSid===A&&s.name('lnk-new3')));await s.openItem('lnk-new3');assert.equal(s.pbtn('بيع هذه القطعة'),undefined,'not the accountant');s.w.close();
 // 5) «جرّب الشاشة الجديدة» في البيع والاستبدال والفواتير بالقديمة
 const old=await JSDOM.fromURL(base+'/old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,y)=>fetch(new URL(u,base+'/'),y);w.localStorage.setItem(C.KEY,seedFor(r))}});
 assert.ok(await until(()=>old.window.eval('!!D.auth&&!syncing')));const od=old.window.document;
 for(const [v,id,href] of [['pos','nwo','/app/sale'],['ex','nwe','/app/exchange'],['iv','nwv','/app/invoices']]){
  old.window.eval(`view='${v}';render()`);assert.ok(await until(()=>od.querySelector('#'+id+' a')),'the link in the old '+v);
  assert.deepEqual([od.querySelector('#'+id+' a').getAttribute('href'),od.querySelector('#'+id+' a').textContent],[href,'جرّب الشاشة الجديدة']);
 }
 old.window.eval("P_.exOp='x';P_.exNo='KS-1';view='pos';render()");assert.ok(await until(()=>/الخطوة ٢ من ٢/.test(od.querySelector('h2').textContent)));assert.equal(od.querySelector('#nwo'),null,'not in the second step of an old exchange');
 old.window.close();srv.close();console.log('app-sell-item OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
