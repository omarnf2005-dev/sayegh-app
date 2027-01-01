// M3.4.3 (خطة M3.4): الاستبدال الشرعي /app/exchange في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: الخطوة الأولى
// بافتراضيات V.ex (عيار 21 والحالة «كسر» والسعر المقترح بنسبة شراء الكسر، ويعود إلى المقترح عند تغيير العيار ويتبع الأسعار حين تصل)،
// والتذكير الشرعي ولا حقل «فرق»، ورفض سعر الغرام الكسري (بلا تقريب)، والثمن كما يحسبه الخادم، وتأكيد الدفع شرطاً، والهوية فوق الحد
// (إلزامية مع aml_enforce واختيارية بدونه)، وأن العملية مطابقة لـ exBuy، والإيصال، ثم الخطوة الثانية في البيع بـ ex_op، وأن فاتورة البيع
// في الخادم مرتبطة بفاتورة الشراء (ex_ref)، وقطعة الكسر مقفلة في نتائج البيع، والمحاسب بلا استبدال.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),S=require('../web/src/app/sale.ts');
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الاستبدال',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(!fn)return s.getItem(C.KEY);const o=JSON.parse(s.getItem(C.KEY));fn(o);return JSON.stringify(o)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name,ring=C.uid();
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});C.enqueue(ns,'settings.set',{scrap_pct:92,aml_usd:4000,usd_rate:1310,aml_enforce:true});
 C.enqueue(ns,'item.add',{item:{id:ring,name:'خاتم جديد',w:4,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 assert.equal((await C.pushAll(ns,napi)).applied,3);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,off=false,at='/app/exchange')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=t=>[...d.querySelectorAll('main button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,set,click,press,btn,stored,box:()=>$('#ex_ok')||$('#sl_ok'),buy:()=>btn('إتمام شراء الكسر'),text:()=>$('main').textContent}};

 // 1) الافتراضيات والتذكير
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid&&s.stored().st.scrap_pct===92));
 assert.ok(/الخطوة ١ من ٢: شراء الذهب القديم/.test(s.$('h1').textContent));assert.ok(/لا يوجد حقل «الفرق»/.test(s.text()));
 assert.ok(![...s.d.querySelectorAll('main label')].some(l=>/فرق/.test(l.textContent)),'no «difference» field');
 assert.deepEqual([s.$('#ex_k').value,s.$('#ex_st').value,s.$('#ex_st').disabled,s.$('#ex_g').value],['21','كسر',true,String(Math.round(121000*92/100))],'the old defaults');
 assert.ok(/92% من سعر اليوم/.test(s.text()));
 s.set('#ex_g','100000');s.set('#ex_k','18');assert.ok(await until(()=>s.$('#ex_g').value===String(Math.round(98000*92/100))),'back to the suggestion on a new carat');s.set('#ex_k','21');
 // 2) الرفض قبل الطابور والتأكيد
 s.set('#ex_w','3');s.set('#ex_g','111000.5');s.click(s.box());assert.ok(await until(()=>/عدداً صحيحاً بلا كسور/.test(s.text())&&s.buy().disabled),'a fractional price is refused, not rounded');
 s.set('#ex_g','111780');assert.equal(s.box().checked,false,'a new amount clears the confirmation');assert.equal(s.buy().disabled,true,'confirm first');
 s.click(s.box());assert.ok(await until(()=>s.box().checked));s.set('#ex_w','3.3');assert.ok(await until(()=>!s.box().checked),'a new weight clears the confirmation');s.click(s.box());assert.ok(await until(()=>s.box().checked));
 // L8: 111,780 is above the store's scrap price (121,000 × 92% = 111,320): the warning, and its confirm before the purchase
 assert.ok(s.$('#ex_pw_box').textContent.includes('أعلى من سعر شراء الكسر في المحل لعيار 21')&&s.$('#ex_pw_box').textContent.includes(fm(111320)),'L8: the warning names the store price');assert.equal(s.buy().disabled,true,'L8: confirm the price first');
 s.click(s.$('#ex_pw'));assert.ok(await until(()=>!s.buy().disabled));
 assert.ok(s.text().includes(fm(Math.round(3.3*111780))+' د.ع'),'the price as the server computes it');
 // 3) الشراء دون اتصال: العملية كما exBuy والإيصال
 s.w.__off=true;await s.press(s.buy());assert.ok(await until(()=>/ورقة شراء كسر/.test(s.text())),'the receipt');
 const op=s.stored().outbox.at(-1);assert.match(op.payload.verify_token,/^[0-9a-f]{32}$/);assert.deepEqual([op.type,op.payload],['scrap.buy',{w:3.3,k:21,price:111780,received:true,verify_token:op.payload.verify_token}]);
 assert.equal(s.stored().auL[0].det,`3.3غ عيار 21 · ${fm(Math.round(3.3*111780))} د.ع`);assert.ok(/المدفوع للزبون/.test(s.text())&&/يُعطى الرقم النهائي عند المزامنة/.test(s.text()));
 assert.equal(s.stored().items[0].id,'ks-'+op.op_id,'the scrap item, as exBuy adds it');
 // 4) الخطوة الثانية في البيع بـ ex_op
 await s.press(s.btn('الخطوة ٢: بيع الذهب الجديد'));assert.ok(await until(()=>s.w.location.pathname==='/app/sale'&&/الخطوة ٢ من ٢: بيع الذهب الجديد/.test(s.$('h1').textContent)),'step 2');
 assert.ok(/تم شراء الكسر/.test(s.text())&&/هذا هو العقد الثاني/.test(s.text()));
 assert.ok(!/تم شراء الكسر \(/.test(s.text()),'no number before it is sent');
 assert.equal(s.d.querySelector('nav[aria-label="البيع والاستبدال"] [aria-current=page]').textContent,'استبدال (شراء كسر ثم بيع)');
 // M3.4.4: رقم فاتورة الشراء يظهر في سطر «تم شراء الكسر» حين تُقرأ من الخادم بمعرّف عمليتها، ولا يُؤخذ من فاتورة تشبهها
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0&&s.stored().invS.some(v=>v.op_id===op.op_id&&v.no)),'the purchase is sent and read back');
 const ksNo=s.stored().invS.find(v=>v.op_id===op.op_id).no;assert.ok(await until(()=>s.text().includes('تم شراء الكسر ('+ksNo+')')),'its number by its operation id: '+ksNo);
 {const x=s.stored();x.invS=x.invS.filter(v=>v.op_id!==op.op_id);x.invS.unshift({no:'KS-OLD',type:'scrap',t:op.t,by:'أحمد',total:Math.round(3.3*111780),lines:[]});s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))}
 assert.ok(await until(()=>!/تم شراء الكسر \(/.test(s.text())),'a look-alike invoice gives no number');s.w.__off=true;
 const ks=s.d.querySelector(`li[data-id="ks-${op.op_id}"]`);assert.ok(ks&&!ks.querySelector('button')&&/لا يدخل فاتورة بيع/.test(ks.textContent),'the scrap just bought is locked');
 await s.press(s.d.querySelector(`li[data-id="${ring}"] button`));assert.ok(await until(()=>s.d.querySelector(`[data-line="${ring}"]`)));s.click(s.box());
 await s.press(s.btn('إتمام البيع'));assert.ok(await until(()=>/فاتورة بيع/.test(s.text())));const sale=s.stored().outbox.at(-1);
 assert.deepEqual([sale.type,sale.payload.ex_op,sale.payload.item_ids],['sale',op.op_id,[ring]]);
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'both sent');
 const rows=(await call('GET','/invoices',null,r.token)).rows,sc=rows.find(v=>v.type==='scrap'),sl=rows.find(v=>v.type==='sale');
 assert.equal(sl.ex_ref,sc.no,'the sale is linked to the scrap purchase on the server');assert.equal(sc.total,Math.round(3.3*111780));
 await s.press(s.btn('بيع جديد'));assert.ok(await until(()=>s.$('h1').textContent==='بيع جديد'),'a new sale is not an exchange');s.w.close();
 // 5) فوق الحد: الهوية إلزامية مع القاعدة، واختيارية بدونها
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid));s.set('#ex_w','50');s.set('#ex_g','120000');
 assert.ok(await until(()=>/اسم الزبون ورقم هويته إلزاميان/.test(s.text())));s.click(s.box());await wait(80);assert.equal(s.buy().disabled,true,'blocked without the identity');
 s.click(s.$('#ex_pw')); // L8: 120,000 is above the store's scrap price
 s.set('#ex_cn',' أبو علي ');s.set('#ex_ci',' K-9 ');assert.ok(await until(()=>!s.buy().disabled));s.w.__off=true;await s.press(s.buy());assert.ok(await until(()=>/ورقة شراء كسر/.test(s.text())));
 {const pl=s.stored().outbox.at(-1).payload;assert.match(pl.verify_token,/^[0-9a-f]{32}$/);assert.deepEqual(pl,{w:50,k:21,price:120000,received:true,customer:{name:'أبو علي',id_no:'K-9'},verify_token:pl.verify_token});}
 assert.ok(/الزبون: أبو علي/.test(s.text())&&/الهوية: K-9/.test(s.text()));s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0));s.w.close();
 C.enqueue(ns,'settings.set',{aml_enforce:false});await C.pushAll(ns,napi);
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid&&!s.stored().st.aml_enforce));s.set('#ex_w','50');s.set('#ex_g','120000');
 assert.ok(await until(()=>/اختياريان، وتُوسم الفاتورة للمراجعة/.test(s.text())));s.click(s.box());await wait(80);
 // INV.6 (قرار المالك 2026-12-29: تنبيه وتأكيد ولا منع): التنبيه وخانة التأكيد، ولا شراء قبلها، ثم الشراء بلا هوية في الخادم
 assert.ok(/المبلغ يبلغ حد الإبلاغ \([\d,]+ د\.ع\) ولم تُكتب هوية الزبون\. يمكنك إتمام العملية، وتُسجَّل في سجل التدقيق تحت مسؤولية المحل\./.test(s.$('#ex_aml').textContent),'the warning');
 assert.ok(s.buy().disabled&&s.$('#ex_why').textContent==='أكّد إتمام العملية فوق حد الإبلاغ بلا هوية أولاً','not before the confirmation');
 s.click(s.$('#ex_aw'));assert.ok(await until(()=>s.$('#ex_why').textContent==='أكّد شراء الكسر بسعر أعلى من سعر المحل أولاً'&&s.buy().disabled),'L8: then the price confirm, in its own words');
 s.click(s.$('#ex_pw'));assert.ok(await until(()=>!s.buy().disabled),'buys without them, once confirmed');
 s.set('#ex_w','51');await wait(80);assert.equal(s.$('#ex_aw').checked,false,'a new amount asks again');s.click(s.$('#ex_aw'));s.click(s.box());assert.ok(await until(()=>!s.buy().disabled));
 await s.press(s.buy());assert.ok(await until(()=>/ورقة شراء كسر/.test(s.text())));assert.equal(s.stored().outbox.at(-1).payload.customer,undefined,'no customer sent');
 assert.ok(/توقيع البائع \(اختياري\): ________/.test(s.text()),'the optional signature line');
 assert.ok(await until(()=>s.stored().outbox.length===0),'the server takes it');s.w.close();
 // 6) السعر المقترح يتبع الأسعار حين تصل، والمحاسب بلا استبدال
 s=await screen(seedFor(r,x=>{x.readSid=A;x.prices={};const {scrap_pct,...st}=x.st;x.st=st}),true);assert.equal(s.$('#ex_g').value,'0');assert.ok(/93% من سعر اليوم/.test(s.text()),'93% when the store has none');
 {const x=s.stored();x.prices={18:98000,21:121000,24:141000};s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))}
 assert.ok(await until(()=>s.$('#ex_g').value===String(Math.round(121000*93/100))),'the suggestion follows the prices');s.w.close();
 s=await screen(seedFor(ac));assert.ok(await until(()=>/البيع والاستبدال للمالك والبائع/.test(s.text())));assert.equal(s.$('#ex_w'),null);s.w.close();
 srv.close();console.log('app-exchange OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
