// U2 (تقرير تجربة الاستخدام: ع3 وع6 وع7 وم1 وم2، موافقة المالك الصريحة 2027-01-01)، في jsdom على الخادم الحقيقي من web/dist-e2e/.
// jsdom لا يرسم ولا يطبّق media، فيثبت هذا الملف البنية التي تعتمد عليها قواعد الهاتف في index.css: شريط الفاتورة أثناء «+ إضافة قطعة
// أخرى» بعدد القطع والإجمالي و«عرض الفاتورة» الذي يعيد الفاتورة، والفاتورة مخفية على الهاتف وقتها؛ وجدول آخر الفواتير في الرئيسية
// tcards بتسمية كل خلية؛ ونص حالة الاتصال باقٍ لقارئ الشاشة؛ وقواعد الهاتف في CSS البناء (44 بكسل، و13 و14 بكسل، والبطاقات).
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),S=require('../web/src/app/sale.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الهاتف',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name,a=C.uid(),b=C.uid();
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});C.enqueue(ns,'wage.set',{origin:T,k:21,fee:25000});
 C.enqueue(ns,'item.add',{item:{id:a,name:'قلادة',w:10,k:21,origin:T,stamped:true,status:'جديد',barcode:'BC-A'}});
 C.enqueue(ns,'item.add',{item:{id:b,name:'حلق',w:4,k:21,origin:T,stamped:true,status:'جديد',barcode:'BC-B'}});
 assert.equal((await C.pushAll(ns,napi)).applied,4);
 const seed=(()=>{const s=mem();C.applyLogin(s,r);return s.getItem(C.KEY)})();
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(at)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,base),o);w.scrollTo=()=>{};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);
  const click=el=>{assert.ok(el,'nothing to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(x=>x.textContent===t);
  return {w,d,$,click,btn}};

 // 1) البيع: قطعة، ثم «+ إضافة قطعة أخرى»: الشريط بالعدد والإجمالي، والفاتورة مخفية على الهاتف؛ «عرض الفاتورة» يعيدها
 let s=await screen('/app/sale');
 const row=id=>s.d.querySelector(`li[data-id="${id}"]`);
 assert.ok(await until(()=>row(a)&&s.btn('إضافة',row(a))),'the items');
 assert.equal(s.$('#sl_bar'),null,'no bar with an empty invoice');
 s.click(s.btn('إضافة',row(a)));assert.ok(await until(()=>s.d.querySelector(`[data-line="${a}"]`)),'in the invoice');
 assert.equal(s.$('#sl_bar'),null,'no bar while the invoice is shown');
 assert.ok(!s.$('#sl_cart').className.includes('hidden'),'the invoice shown');
 s.click(s.btn('+ إضافة قطعة أخرى'));
 assert.ok(await until(()=>s.$('#sl_bar')),'the bar while adding more');
 assert.ok(/(^|\s)hidden(\s|$)/.test(s.$('#sl_cart').className)&&s.$('#sl_cart').className.includes('md:flex'),'the invoice hidden on phones only');
 const tot=()=>s.$('#sl_bar').textContent;
 assert.ok(/^1 قطعة · [0-9,]+ د\.ع/.test(tot()),'count and total: '+tot());
 s.click(s.btn('إضافة',row(b)));assert.ok(await until(()=>!s.$('#sl_bar')&&s.d.querySelector(`[data-line="${b}"]`)),'adding returns to the invoice, as before');
 s.click(s.btn('+ إضافة قطعة أخرى'));assert.ok(await until(()=>s.$('#sl_bar')&&/^2 قطعة · /.test(tot())),'the bar follows the invoice');
 const total=s.d.querySelector('#sl_cart .text-gold-ink .num').textContent;assert.ok(tot().includes(total),'the same total as the invoice');
 s.click(s.btn('عرض الفاتورة',s.$('#sl_bar')));
 assert.ok(await until(()=>!s.$('#sl_bar')&&!/(^|\s)hidden(\s|$)/.test(s.$('#sl_cart').className)),'back to the invoice');
 s.w.close();

 // 2) الرئيسية: جدول آخر الفواتير بطاقات على الهاتف بتسمية كل خلية؛ ونص الاتصال باقٍ لقارئ الشاشة
 await C.pullState(ns,napi);C.enqueue(ns,'sale',S.salePayload(C.load(ns),{...S.emptyCart(),ids:[a],ok:true}));assert.equal((await C.pushAll(ns,napi)).applied,1);
 s=await screen('/app');
 assert.ok(await until(()=>s.$('table.tcards tbody tr')),'the recent invoices');
 assert.deepEqual([...s.$('table.tcards tbody tr').querySelectorAll('td')].map(x=>x.dataset.label),['الرقم','الوقت','القطع','الإجمالي','الدفع'],'a label on every cell');
 const net=[...s.d.querySelectorAll('header [role=status]')].find(x=>x.querySelector('i'));
 assert.ok(net&&net.querySelector('.max-md\\:sr-only')&&net.textContent.length>2,'the dot alone on phones, the text for screen readers');
 s.w.close();

 // 3) قواعد الهاتف في CSS البناء
 const css=fs.readdirSync(path.join(DIST,'assets')).filter(f=>f.endsWith('.css')).map(f=>fs.readFileSync(path.join(DIST,'assets',f),'utf8')).join('')
  +[...(await (await fetch(base+'/app/sale')).text()).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m=>m[1]).join('');
 const js=fs.readdirSync(path.join(DIST,'assets')).filter(f=>f.endsWith('.js')).map(f=>fs.readFileSync(path.join(DIST,'assets',f),'utf8')).join('');
 const all=css+js;
 for(const x of ['min-height:44px','.tcards','td[data-label]','font-size:13px','font-size:14px'])assert.ok(all.replace(/\s/g,'').includes(x),'the phone rule '+x);
 console.log('app-phone OK');
 srv.close();process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
