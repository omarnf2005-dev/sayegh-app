// M3.4.1 (خطة M3.4): شاشة البيع /app/sale في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: النتائج كما plist والقطع
// الممنوعة والكسر مقفلة بسببها بلا زر، ومسح باركود ممنوع يسجّل المحاولة كما pick، والإضافة بالزر وبالباركود، وتفصيل كل قطعة من المحرك،
// وتنبيه السعر غير المحدَّث وعيار بلا سعر، والتكلفة والهامش للمالك وحده، والأجرة المعدّلة بلا كسور، و«إتمام البيع» معطّلاً حتى التأكيد
// ورقم عملية البطاقة، وأن تغيير السلة يرفع التأكيد، والبيع دون اتصال (العملية مطابقة لـ salePayload، والقطعة تخرج من النتائج، والإيصال
// «يُعطى الرقم النهائي عند المزامنة») ثم رقمه بعد الإرسال وفاتورته في الخادم، و«إلغاء» يسجّل السلة غير المقبوضة، وبقاء السلة عند التنقّل،
// والطباعة، والمحاسب بلا بيع، وروابط القسم.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),I=require('../web/src/app/items.ts'),S=require('../web/src/app/sale.ts');
const {cspWatch}=require('./csp-watch.js'),CSPV=[]; // M4.1.3: CSP التطبيق (APP_CSP)، كل نافذة تُراقَب، ولا خرق في آخر الملف
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const fm=n=>Math.round(n).toLocaleString('en-US');
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات البيع',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(!fn)return s.getItem(C.KEY);const o=JSON.parse(s.getItem(C.KEY));fn(o);return JSON.stringify(o)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name;
 const id={neck:C.uid(),ear:C.uid(),held:C.uid(),nine:C.uid()};
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});C.enqueue(ns,'wage.set',{origin:T,k:21,fee:25000});
 for(const [k,name,w,kr,status,note,barcode] of [['neck','قلادة فينيسي',18.4,21,'جديد','','BC-NECK'],['ear','حلق دائري',6.2,21,'جديد','','BC-EAR'],['held','سوار مخرّم',12,21,'محجوزة','سارة محمود','BC-HELD'],['nine','خاتم عيار 9',2,9,'جديد','','BC-NINE']])
  C.enqueue(ns,'item.add',{item:{id:id[k],name,w,k:kr,origin:T,stamped:true,status,note,barcode}});
 const scrap='ks-'+C.enqueue(ns,'scrap.buy',{w:3,k:18,price:90000,received:true}).op_id;
 assert.equal((await C.pushAll(ns,napi)).applied,7);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,off=false,at='/app/sale')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.print=()=>{w.__printed=(w.__printed||0)+1};w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed);w.__csp=cspWatch(w,base,CSPV,{google:true})}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);w.__csp.scan();
  const set=(q,v)=>{const el=typeof q==='string'?$(q):q,P=w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=t=>[...d.querySelectorAll('main button')].find(b=>b.textContent.trim()===t);
  const leaves=el=>{const tw=d.createTreeWalker(el,4),out=[];while(tw.nextNode()){const t=tw.currentNode.textContent.trim();if(t)out.push(t)}return out.join(' ')};
  const row=x=>$(`li[data-id="${x}"]`),line=x=>$(`[data-line="${x}"]`);
  const notes=()=>[...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const enter=()=>$('input[type=search]').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  const box=()=>$('#sl_ok'),done=()=>btn('إتمام البيع');
  return {w,d,$,set,click,press,btn,leaves,row,line,notes,stored,enter,box,done,text:()=>$('main').textContent}};
 const say=async(s,t,why)=>assert.ok(await until(()=>s.notes().some(n=>n.includes(t))),why+': '+t+' in '+JSON.stringify(s.notes()));

 // 1) النتائج: القطع المتاحة بسعرها وزرها، والممنوعة والكسر مقفلة بلا زر
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid&&s.row(id.neck)),'the results');
 const st0=s.stored(),pNeck=I.expected(st0,st0.items.find(i=>i.id===id.neck)),pEar=I.expected(st0,st0.items.find(i=>i.id===id.ear));
 assert.ok(/قلادة فينيسي/.test(s.leaves(s.row(id.neck)))&&s.leaves(s.row(id.neck)).includes(fm(pNeck.total))&&s.leaves(s.row(id.neck)).includes('3.68 مثقال'),'name, mithqal and price: '+s.leaves(s.row(id.neck)));
 assert.ok(s.row(id.neck).querySelector('button'),'an add button');
 assert.ok(/لا يُباع: سارة محمود/.test(s.leaves(s.row(id.held)))&&!s.row(id.held).querySelector('button'),'reserved: locked with its reason');
 assert.ok(/لا يدخل فاتورة بيع/.test(s.leaves(s.row(scrap)))&&!s.row(scrap).querySelector('button'),'scrap: locked');
 assert.ok(/لا سعر/.test(s.leaves(s.row(id.nine))),'no price for 9');
 assert.equal(s.done(),undefined,'no complete button with an empty invoice');
 // 2) مسح باركود ممنوع: المحاولة كما pick
 const q0=s.stored().outbox.length;s.set('input[type=search]','BC-HELD');await wait(60);s.enter();await say(s,'لا يمكن بيعها: سارة محمود','blocked scan');
 const at=s.stored().outbox.at(-1);assert.deepEqual([at.type,at.payload],['attempt.log',{kind:'blocked_item',detail:'سوار مخرّم: سارة محمود'}]);assert.equal(s.stored().outbox.length,q0+1);
 s.set('input[type=search]','BC-EAR');assert.ok(await until(()=>s.row(id.ear)&&!s.row(id.neck)),'typed, a barcode finds its item');
 s.set('input[type=search]','نتيجة لا توجد');await wait(60);assert.ok(/لا نتائج/.test(s.text()));s.enter();await say(s,'لا قطعة بهذا الباركود','unknown barcode');
 // 3) الإضافة بالباركود وبالزر، وتفصيل كل قطعة
 s.set('input[type=search]','BC-NECK');await wait(60);s.enter();assert.ok(await until(()=>s.line(id.neck)),'added by barcode');assert.equal(s.$('input[type=search]').value,'','the field is cleared for the next scan');
 await s.press(s.row(id.ear).querySelector('button'));assert.ok(await until(()=>s.line(id.ear)));assert.ok(/أُضيفت ✓/.test(s.leaves(s.row(id.ear))),'marked as added');
 const ln=s.leaves(s.line(id.neck));assert.ok(ln.includes(fm(pNeck.metal))&&ln.includes(fm(pNeck.wage))&&ln.includes(fm(pNeck.stamp))&&ln.includes('25,000 للمثقال')&&ln.includes('18.4 × 121,000'),'the breakdown: '+ln);
 assert.ok(!/التكلفة/.test(ln),'no cost on an item without one');
 assert.ok(/الفاتورة · 2 قطعة/.test(s.text()));assert.ok(s.text().includes(fm(pNeck.total+pEar.total)+' د.ع'),'the total');
 assert.ok(/دون حد طلب الهوية \(5,240,000 د.ع\)/.test(s.text()),'the limit line');assert.ok(/البيع بالتقابض في المجلس، نقداً أو بطاقة فقط/.test(s.text()),'the in-person line');
 assert.equal(s.btn('لاحقاً'),undefined,'no «later»');
 // 4) التأكيد والبطاقة والأجرة
 assert.equal(s.done().disabled,true,'disabled before receipt is confirmed');s.click(s.box());assert.ok(await until(()=>s.done().disabled===false),'enabled once confirmed');
 await s.press(s.btn('بطاقة / POS'));assert.ok(await until(()=>s.$('#sl_card')));assert.equal(s.box().checked,true,'the payment method keeps the confirmation');
 assert.ok(await until(()=>s.done().disabled&&/رقم عملية الجهاز البنكي/.test(s.text())),'a card needs its number');s.set('#sl_card','  77-POS ');assert.ok(await until(()=>!s.done().disabled));
 await s.press([...s.line(id.neck).querySelectorAll('button')].find(b=>/تعديل أجرة/.test(b.textContent)));assert.ok(await until(()=>s.$('#wo_'+id.neck)));
 assert.equal(s.$('#wo_'+id.neck).placeholder,'25000');
 s.set('#wo_'+id.neck,'1.5');assert.ok(await until(()=>/عدداً صحيحاً بلا كسور/.test(s.text())),'a fraction is refused');
 assert.equal(s.box().checked,false,'a new amount clears the confirmation');s.click(s.box());assert.ok(await until(()=>s.box().checked));await wait(100);assert.equal(s.done().disabled,true,'a refused wage blocks the sale');
 s.set('#wo_'+id.neck,'9000');s.click(s.box());assert.ok(await until(()=>!s.done().disabled));
 const st1=s.stored(),pN9=I.expected(st1,st1.items.find(i=>i.id===id.neck),9000);assert.ok(s.leaves(s.line(id.neck)).includes(fm(pN9.wage))&&s.leaves(s.line(id.neck)).includes('9,000 للمثقال'),'the overridden wage');
 // 5) بقاء السلة عند التنقّل داخل التطبيق
 s.click([...s.d.querySelectorAll('nav[aria-label=الأقسام] a')].find(a=>a.textContent==='المخزون'));assert.ok(await until(()=>s.$('h1').textContent==='المخزون'));
 s.click([...s.d.querySelectorAll('nav[aria-label=الأقسام] a')].find(a=>a.textContent==='البيع والاستبدال'));assert.ok(await until(()=>s.$('h1')&&s.$('h1').textContent==='بيع جديد'&&s.line(id.neck)),'the cart is still there');
 assert.equal(s.box().checked,true);
 // 6) البيع دون اتصال: العملية والإيصال، ثم الرقم بعد الإرسال
 s.w.__off=true;const cart={...S.emptyCart(),ids:[id.neck,id.ear],pay:'card',card:'  77-POS ',wg:{[id.neck]:9000},ok:true},want=S.salePayload(s.stored(),cart);
 await s.press(s.done());assert.ok(await until(()=>/يُعطى الرقم النهائي عند المزامنة/.test(s.text())),'the receipt, numbered at sync');
 const op=s.stored().outbox.at(-1);assert.match(op.payload.verify_token,/^[0-9a-f]{32}$/,'L.13.3b: the verification code');assert.deepEqual([op.type,op.payload],['sale',{...want,verify_token:op.payload.verify_token,quote:op.payload.quote}]);{const q=op.payload.quote,inv=s.stored().invL.find(v=>v.op_id===op.op_id);assert.ok(q&&inv&&q.total===inv.total&&inv.lines.every(l=>q.lines[l.item.id].gp===l.gp&&q.lines[l.item.id].stamp===l.stamp),'H2: the receipt\'s figures ride with the sale');}
 assert.equal(s.stored().auL[0].det,`قلادة فينيسي، حلق دائري · ${fm(pN9.total+pEar.total)} د.ع · قبض مؤكد`);
 assert.ok(/عملية الجهاز 77-POS/.test(s.text())&&/فاتورة بيع/.test(s.text())&&s.text().includes(fm(pN9.total+pEar.total)),'the receipt');
 assert.equal(s.stored().invL[0].op_id,op.op_id,'the local invoice');
 await s.press(s.btn('طباعة'));assert.equal(s.w.__printed,1,'print');
 assert.ok(!s.stored().items.some(i=>i.id===id.neck||i.id===id.ear),'the sold items are gone locally');
 const put=fn=>{const x=s.stored();fn(x);s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))};
 put(x=>x.invS.unshift({op_id:op.op_id,no:'S-TAB',type:'sale',t:op.t+5,by:'أحمد',total:1,lines:[]}));assert.ok(await until(()=>s.text().includes('رقم S-TAB')),'numbered in another tab: found by its operation');
 put(x=>{x.invS=x.invS.filter(v=>v.no!=='S-TAB')});assert.ok(await until(()=>/يُعطى الرقم النهائي عند المزامنة/.test(s.text())));
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'sent');
 assert.ok(await until(()=>s.stored().invS.some(v=>v.op_id===op.op_id)),'read back with its operation id');const inv=s.stored().invS.find(v=>v.op_id===op.op_id);assert.ok(/^S/.test(String(inv.no)),'numbered: '+inv.no);
 assert.deepEqual([inv.type,inv.t],['sale',op.t]);assert.ok(await until(()=>s.text().includes('رقم '+inv.no)&&!/يُعطى الرقم النهائي عند المزامنة/.test(s.text())),'the open receipt shows its number');
 const put2=fn=>{const x=s.stored();fn(x);s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))};
 put2(x=>{x.invS.unshift({no:'S-OLD',type:'sale',t:op.t,by:inv.by,total:inv.total,lines:[]});x.invS.unshift({op_id:C.uid(),no:'S-TWIN',type:'sale',t:op.t,by:inv.by,total:inv.total,lines:[]})});await wait(150);
 assert.ok(s.text().includes('رقم '+inv.no)&&!s.text().includes('S-TWIN')&&!s.text().includes('S-OLD'),'another invoice of the same contents is never taken for it');
 put2(x=>{x.invS=x.invS.filter(v=>v.no!==inv.no)});assert.ok(await until(()=>/يظهر الرقم في الفواتير/.test(s.text())),'sent, its invoice not read: no number, even with look-alikes');
 assert.ok(!s.text().includes('S-TWIN')&&!s.text().includes('S-OLD'));
 put2(x=>x.invS.unshift(inv));assert.ok(await until(()=>s.text().includes('رقم '+inv.no)));
 await s.press(s.btn('بيع جديد'));assert.ok(await until(()=>s.$('input[type=search]')));assert.ok(/الفاتورة · فارغة/.test(s.text()),'a new, empty invoice');
 assert.equal(s.row(id.neck),null,'the sold item is no longer offered');
 const srvInv=(await call('GET','/invoices',null,r.token)).rows.find(v=>v.no===inv.no);assert.equal(srvInv.total,pN9.total+pEar.total,'the server priced it the same');assert.equal(srvInv.card_no,'77-POS');
 assert.ok(!(await call('GET','/state',null,r.token)).items.some(i=>i.id===id.neck),'sold on the server');
 // 7) «إلغاء» يسجّل السلة غير المقبوضة، ولا يسجّل شيئاً للسلة الفارغة
 await s.press(s.row(id.nine).querySelector('button'));assert.ok(await until(()=>s.line(id.nine)));assert.ok(/لا سعر لعيار 9 — لا يمكن البيع/.test(s.text()),'no price for 9');
 s.click(s.box());assert.ok(await until(()=>s.done().disabled&&/سعر الغرام لهذا العيار غير مُدخل/.test(s.text())),'cannot sell a carat with no price');
 s.click(s.box());s.w.__off=true;const q1=s.stored().outbox.length;await s.press(s.btn('إلغاء'));assert.ok(await until(()=>s.stored().outbox.length===q1+1));
 assert.deepEqual(s.stored().outbox.at(-1).payload,{kind:'abandoned',detail:'1 قطعة · 0 د.ع · أُلغيت قبل تأكيد القبض'});assert.ok(/الفاتورة · فارغة/.test(s.text()));
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0));s.w.close();
 // 8) التكلفة والهامش للمالك وحده، وتنبيها السعر
 const withCost=x=>{x.readSid=A;x.items=[{id:'it-c',name:'خاتم بتكلفة',w:5,k:21,origin:T,status:'جديد',stamped:true,barcode:'BC-C',note:'',branch:'main',cost:{total:500000}},{id:'it-big',name:'طقم ثقيل',w:50,k:21,origin:T,status:'جديد',stamped:true,barcode:'BC-BIG',note:'',branch:'main'}];x.prices={18:98000,21:121000,24:141000};x.wages={[T]:{21:25000}};x.ptk={18:1,21:1,24:1};x.pt=1;x.st={...x.st,stamp_fee:2000,aml_usd:4000,usd_rate:1310}};
 s=await screen(seedFor(r,withCost),true);assert.ok(await until(()=>s.row('it-c')));await s.press(s.row('it-c').querySelector('button'));assert.ok(await until(()=>s.line('it-c')));
 const pc=I.expected(s.stored(),s.stored().items[0]);assert.ok(s.leaves(s.line('it-c')).includes(`التكلفة 500,000 · الهامش ${fm(pc.total-500000)}`),'cost and margin for the owner: '+s.leaves(s.line('it-c')));
 assert.ok(/دون حد طلب الهوية/.test(s.text()));await s.press(s.row('it-big').querySelector('button'));assert.ok(await until(()=>/فوق حد طلب الهوية \(5,240,000 د.ع\)/.test(s.text())),'above the limit');
 await say(s,'سعر اليوم لم يُحدَّث','stale');assert.ok(/سعر عيار 21 لم يُحدَّث اليوم/.test(s.text()),'the line warning');assert.ok([...s.d.querySelectorAll('main a')].some(a=>a.textContent==='حدّثه'),'the owner can update');
 s.w.close();
 s=await screen(seedFor(sl,withCost),true);assert.ok(await until(()=>s.row('it-c')));await s.press(s.row('it-c').querySelector('button'));assert.ok(await until(()=>s.line('it-c')));
 assert.ok(!/التكلفة/.test(s.leaves(s.line('it-c'))),'no cost for the seller');assert.ok(![...s.d.querySelectorAll('main a')].some(a=>a.textContent==='حدّثه'));s.w.close();
 s=await screen(seedFor(r,x=>{withCost(x);x.prices={21:121000}}),true);await say(s,'لم تُدخَل أسعار العيارات الإلزامية','missing');s.w.close();
 // 9) المحاسب، وروابط القسم
 s=await screen(seedFor(ac));await say(s,'البيع والاستبدال للمالك والبائع','accountant');assert.equal(s.$('input[type=search]'),null);s.w.close();
 s=await screen(seedFor(r));const bar=s.d.querySelectorAll('nav[aria-label=الأقسام]')[1];assert.equal(bar.querySelector('a[aria-label="بيع جديد"]').getAttribute('href'),'/app/sale','the phone «+»');
 assert.deepEqual([...s.d.querySelectorAll('nav[aria-label="البيع والاستبدال"] a')].map(a=>a.getAttribute('href')),['/app/sale','/app/exchange','/app/invoices'],'sale, exchange, and invoices in the old app for now');
 assert.equal(s.d.querySelector('nav[aria-label=الأقسام] [aria-current=page]').textContent,'البيع والاستبدال');s.w.close();
 assert.deepEqual(CSPV,[],'CSP: '+CSPV.join(' | '));
 srv.close();console.log('app-sale OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
