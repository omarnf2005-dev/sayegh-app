// M3.3.1 (خطة M3.3): قائمة المخزون (/app/inventory) في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/ (تفشل إن غابت). يثبت:
// الجدول (الاسم والباركود، والوزن بالغرام والمثقال، والعيار والمنشأ، والحالة ووسم «غير موسومة»، والسعر المتوقع بأرقام المحرك، و«لا سعر»
// لعيار بلا سعر)، والمجاميع بلا الأمانات، والبحث والتصفية والشرائح، والصفحات المحلية من 100 وأن التصفية تعيدها إلى الأولى، واختيار
// الفرع المشترك مع القديمة، وتنبيه ما قبل القراءة الأولى، والأدوار (رابطا الاستيراد والفروع للمالك منذ M3.9.7، و/#imp في القديمة)، والروابط بين الواجهتين.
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات المخزون',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 // البيانات: الأسعار والأجور وست قطع وأمانة، من طبقة العميل نفسها
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const org=(await call('GET','/state',null,r.token)).origins.map(o=>o.name),T=org[0],I2=org[1];
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,22:127000,24:141000}});
 C.enqueue(ns,'wage.set',{origin:T,k:21,fee:5000});C.enqueue(ns,'wage.set',{origin:T,k:22,fee:7000});C.enqueue(ns,'wage.set',{origin:I2,k:18,fee:6000});
 const it=(id,name,w,k,origin,x={})=>C.enqueue(ns,'item.add',{item:{id,name,w,k,origin,stamped:true,status:'جديد',note:'',...x}});
 it('inv-001','قلادة سلسلة فينيسي',18.4,21,T,{barcode:'GD3A91F0'});
 it('inv-002','سوار مخرّم',12,21,T,{status:'محجوزة',note:'أم علي'});
 it('inv-003','خاتم فص زركون',4.6,21,I2);
 it('inv-004','محبس رجالي',9.1,18,I2,{stamped:false});
 it('inv-005','طقم عرس',46.3,22,T,{status:'عند الورشة'});
 it('inv-006','حلق صغير',2.5,9,T);
 C.enqueue(ns,'amanah.add',{customer:'أبو حسن',w:7,k:21,due:'2030-01-01',reason:'فحص',name:'سلسلة للفحص'});
 assert.equal((await C.pushAll(ns,napi)).applied,11,'the data');
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(seed,at='/app/inventory',off=false)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,beforeParse(w){
   w.fetch=(u,o)=>off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=typeof q==='string'?$(q):q,P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const rows=()=>[...d.querySelectorAll('table tbody tr')],ids=()=>rows().map(tr=>tr.dataset.id);
  const cards=()=>[...d.querySelectorAll('section[aria-label="القطع"] ul li')].map(li=>li.dataset.id);
  const leaves=el=>{const tw=d.createTreeWalker(el,4),out=[];while(tw.nextNode()){const t=tw.currentNode.textContent.trim();if(t)out.push(t)}return out.join(' ')};
  const cells=id=>[...d.querySelector(`tr[data-id="${id}"]`).querySelectorAll('td')].map(leaves);
  const chip=t=>[...d.querySelectorAll('[role=group] button')].find(b=>b.textContent.startsWith(t));
  const btn=t=>[...d.querySelectorAll('main button')].find(b=>b.textContent===t);
  const press=async el=>{await wait(60);click(el)};
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,set,click,rows,ids,cards,cells,chip,btn,press,stored,text:()=>$('main').textContent}};
 const sel=(s,label)=>s.$(`select[aria-label="${label}"]`);

 // 1) الجدول بعد القراءة الأولى، بأرقام المحرك
 let s=await screen(seedFor(r));
 assert.ok(await until(()=>s.rows().length===7),'six items and the amanah, after the first read');
 assert.ok(!/لم تُقرأ بيانات المتجر/.test(s.text()),'read');
 assert.deepEqual(s.cells('inv-001'),['قلادة سلسلة فينيسي GD3A91F0','18.4 غ 3.68 مثقال','21',T,'جديد','2,246,800'],'metal 2,226,400 + wage 18,400 + stamp 2,000');
 assert.deepEqual(s.cells('inv-004'),['محبس رجالي '+'GD'+'inv-004'.slice(0,8),'9.1 غ 1.82 مثقال','18',I2,'جديد غير موسومة','904,720'],'metal 891,800 + wage 10,920 + stamp 2,000');
 assert.deepEqual(s.cells('inv-002').slice(4),['محجوزة','1,466,000']);assert.deepEqual(s.cells('inv-005').slice(4),['عند الورشة','5,946,920']);
 assert.equal(s.cells('inv-006')[5],'لا سعر لعيار 9','a carat with no price');
 const am=s.rows().map(tr=>tr.dataset.id).find(id=>!id.startsWith('inv-'));assert.deepEqual(s.cells(am).slice(3,6),['غير محدد','أمانة','847,000'],'the amanah: stamp 0, as calc');
 assert.ok(/^6 قطعة · 92\.9 غ · 18\.58 مثقال$/.test(s.$('main h1').nextElementSibling.textContent),'totals without the amanah: '+s.$('main h1').nextElementSibling.textContent);
 assert.deepEqual(s.cards(),s.ids(),'the phone cards: the same items in the same order');
 assert.ok(/عرض 7 من 7/.test(s.text()));assert.equal(s.btn('عرض المزيد'),undefined);
 // 2) البحث والتصفية والشرائح
 const only=async(want,why)=>assert.ok(await until(()=>JSON.stringify(s.ids().sort())===JSON.stringify(want.sort())),why+': '+s.ids());
 s.set('input[aria-label="بحث"]','GD3A');await only(['inv-001'],'by barcode');
 s.set('input[aria-label="بحث"]','خاتم');await only(['inv-003'],'by name');
 s.set('input[aria-label="بحث"]','9.1');await only(['inv-004'],'by weight');
 s.set('input[aria-label="بحث"]','لا شيء');assert.ok(await until(()=>/لا توجد قطع/.test(s.text())),'nothing');
 s.set('input[aria-label="بحث"]','');s.set(sel(s,'العيار'),'21');await only(['inv-001','inv-002','inv-003',am],'carat 21');assert.ok(/^6 قطعة/.test(s.$('main h1').nextElementSibling.textContent),'the totals are the store’s, not the filter’s');
 s.set(sel(s,'المنشأ'),T);await only(['inv-001','inv-002'],'and Turkish');
 s.set(sel(s,'الحالة'),'محجوزة');await only(['inv-002'],'and reserved');
 s.set(sel(s,'العيار'),'');s.set(sel(s,'المنشأ'),'');s.set(sel(s,'الحالة'),'');assert.ok(await until(()=>s.rows().length===7));
 assert.ok(['الكل 7','جديد 4','أمانة 1','محجوزة 1','عند الورشة 1','غير موسومة 1'].every(t=>s.chip(t)),'the chips with their counts');assert.equal(s.chip('كسر'),undefined,'no chip for a status with none');
 await s.press(s.chip('جديد'));await only(['inv-001','inv-003','inv-004','inv-006'],'the new chip');assert.equal(s.chip('جديد').getAttribute('aria-pressed'),'true');
 await s.press(s.chip('غير موسومة'));await only(['inv-004'],'and unstamped');
 await s.press(s.chip('الكل'));assert.ok(await until(()=>s.rows().length===7),'all again');
 assert.deepEqual([...sel(s,'المنشأ').options].slice(-2).map(o=>o.textContent),['كسر','غير محدد'],'the origins as the old filter');s.w.close();
 // 3) صفحات من 100، والتصفية تعيدها إلى الأولى
 for(let i=0;i<200;i++)db.prepare("INSERT INTO items(id,store_id,name,w,k,origin,status,stamped,barcode,note,updated_at,added_at,branch_id) VALUES(?,?,?,?,?,?,'جديد',1,?,'',?,?,'main')").run('pg-'+String(i).padStart(3,'0'),A,'قطعة '+i,1+i/10,i%2?21:18,T,'PG'+i,1000+i,1000+i);
 s=await screen(seedFor(r));assert.ok(await until(()=>s.rows().length===100),'100 rows');assert.ok(/عرض 100 من 207/.test(s.text()));
 await s.press(s.btn('عرض المزيد'));assert.ok(await until(()=>s.rows().length===200));await s.press(s.btn('عرض المزيد'));assert.ok(await until(()=>s.rows().length===207));
 assert.equal(s.btn('عرض المزيد'),undefined);assert.equal(new Set(s.ids()).size,207,'no row twice');
 s.set(sel(s,'العيار'),'18');assert.ok(await until(()=>s.rows().length===100&&/عرض 100 من 101/.test(s.text())),'a filter starts again from the first page');assert.ok(s.btn('عرض المزيد'),'one more row: show more');await s.press(s.btn('عرض المزيد'));assert.ok(await until(()=>s.rows().length===101));assert.equal(s.btn('عرض المزيد'),undefined);s.w.close();
 // 4) الفرع المختار، مشترك مع القديمة
 db.prepare("INSERT OR IGNORE INTO branches(id,store_id,name,active) VALUES('main',?,'الرئيسي',1)").run(A);db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('b2',?,'فرع المنصور',1)").run(A);
 db.prepare("UPDATE items SET branch_id='b2' WHERE store_id=? AND id IN ('inv-002','inv-005')").run(A);
 s=await screen(seedFor(r));assert.ok(await until(()=>s.$('#inv_br')&&s.rows().length===100),'the branch picker');
 s.set('#inv_br','b2');await only(['inv-002','inv-005'],'branch b2');assert.equal(s.stored().brSel,'b2','kept in the shared storage');
 const old=await JSDOM.fromURL(base+'/old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,x)=>fetch(new URL(u,base+'/'),x);w.localStorage.setItem(C.KEY,s.w.localStorage.getItem(C.KEY))}});
 assert.ok(await until(()=>old.window.eval('!!D.auth&&!syncing')));assert.deepEqual(JSON.parse(old.window.eval('JSON.stringify(IT().map(i=>i.id).sort())')),['inv-002','inv-005'],'the old app shows the same branch');old.window.close();
 s.set('#inv_br','');assert.ok(await until(()=>s.rows().length===100));s.w.close();
 // 5) قبل القراءة الأولى، والأدوار، والروابط
 s=await screen(seedFor(r),'/app/inventory',true);assert.ok(await until(()=>/لم تُقرأ بيانات المتجر على هذا الجهاز بعد/.test(s.text())),'not read yet');assert.ok(/لا توجد قطع/.test(s.text()));s.w.close();
 s=await screen(seedFor(r));const imp=[...s.d.querySelectorAll('main a')].find(a=>a.textContent==='استيراد من Excel');assert.equal(imp.getAttribute('href'),'/app/import','import, in the new app (M3.9.7)');
 assert.equal([...s.d.querySelectorAll('main a')].find(a=>a.textContent==='الفروع').getAttribute('href'),'/app/branches','the branches (M3.9.7)');
 const navs=[...s.d.querySelectorAll('nav[aria-label="الأقسام"]')];assert.equal(navs[0].querySelector('[aria-current=page]').textContent,'المخزون');
 assert.equal([...navs[0].querySelectorAll('a')].find(a=>a.textContent==='المخزون').getAttribute('href'),'/app/inventory');
 assert.equal([...navs[1].querySelectorAll('a')].find(a=>a.textContent==='المخزون').getAttribute('href'),'/app/inventory','and in the phone bar');s.w.close();
 s=await screen(seedFor(sl));assert.ok(await until(()=>s.rows().length===100),'the seller sees the list');assert.equal([...s.d.querySelectorAll('main a')].find(a=>a.textContent==='استيراد من Excel'),undefined,'no import for the seller');assert.equal([...s.d.querySelectorAll('main a')].find(a=>a.textContent==='الفروع'),undefined,'no branches for the seller');
 assert.equal(s.$('#inv_br'),null,'no branch picker for the seller');s.w.close();
 const oldAt=async(x,hash)=>{const o=await JSDOM.fromURL(base+'/old/'+hash,{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,y)=>fetch(new URL(u,base+'/'),y);w.localStorage.setItem(C.KEY,seedFor(x))}});assert.ok(await until(()=>o.window.eval('!!D.auth&&!syncing')));await wait(300);return o};
 let o=await oldAt(r,'#imp');assert.equal(o.window.eval('view'),'imp','/#imp opens the old import');assert.ok(/استيراد البيانات/.test(o.window.document.querySelector('h2').textContent));o.window.close();
 o=await oldAt(sl,'#imp');assert.equal(o.window.eval('view'),'home','not for a seller');o.window.close();
 o=await oldAt(r,'#nothing');assert.equal(o.window.eval('view'),'home','an unknown tab is ignored');o.window.close();
 o=await oldAt(r,'');assert.ok(await until(()=>o.window.eval('!syncing')));o.window.eval("view='inv';render()");
 assert.ok(await until(()=>o.window.document.querySelector('#nwi a')),'the link in the old inventory');assert.equal(o.window.document.querySelector('#nwi a').getAttribute('href'),'/app/inventory');o.window.close();
 srv.close();console.log('app-inventory OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
