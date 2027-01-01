// U5 (تقرير التصميم م4 وم5 وم6 وم7، موافقة المالك الصريحة 2027-01-01)، في jsdom على الخادم الحقيقي من web/dist-e2e/: صف البيع يضيف
// القطعة بضغطة مرة واحدة ولا يسجّل محاولة بيع لقطعة ممنوعة، وزر «إضافة» ثانوي، ورمز القطعة آخر أربعة أحرف؛ والمخزون بلا رقاقة «جديد»،
// وروابطه الثانوية خلف «المزيد» على الهاتف، ورقائقه صف واحد.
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الصفوف',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name,a=C.uid(),b=C.uid(),w=C.uid();
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});C.enqueue(ns,'wage.set',{origin:T,k:21,fee:25000});
 C.enqueue(ns,'item.add',{item:{id:a,name:'قلادة',w:10,k:21,origin:T,stamped:true,status:'جديد',barcode:'GD2de767a6'}});
 C.enqueue(ns,'item.add',{item:{id:b,name:'حلق',w:4,k:21,origin:T,stamped:true,status:'جديد',barcode:'BC-B'}});
 C.enqueue(ns,'item.add',{item:{id:w,name:'خاتم',w:5,k:21,origin:T,stamped:true,status:'عند الورشة',barcode:'BC-W'}});
 assert.equal((await C.pushAll(ns,napi)).applied,5);
 const seed=(()=>{const s=mem();C.applyLogin(s,r);return s.getItem(C.KEY)})();
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(at)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,base),o);w.scrollTo=()=>{};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);
  const click=el=>{assert.ok(el,'nothing to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(x=>x.textContent===t);
  return {w,d,$,click,btn}};

 // 1) البيع: الضغط على الصف يضيف القطعة مرة واحدة، وزر «إضافة» ثانوي يضيفها مرة واحدة كذلك، والذهبي الممتلئ لـ«إتمام البيع» وحده
 let s=await screen('/app/sale');
 const row=id=>s.d.querySelector(`li[data-id="${id}"]`),lines=()=>s.d.querySelectorAll('[data-line]').length;
 assert.ok(await until(()=>row(a)&&row(b)&&row(w)),'the items');
 assert.ok(!s.btn('إضافة',row(a)).className.includes('bg-gold'),'the add button is secondary');
 assert.ok(row(a).textContent.includes('…67a6')&&!row(a).textContent.includes('GD2de767a6'),'the code is its last four characters');
 assert.equal(row(a).querySelector('[title]').getAttribute('title'),'GD2de767a6','the whole code on hover');
 const out0=()=>JSON.parse(s.w.localStorage.getItem(C.KEY)).outbox.length,o0=out0();
 s.click(row(w).querySelector('.font-extrabold'));await wait(150);
 assert.equal(lines(),0,'a tap on a piece at the workshop adds nothing');assert.equal(out0(),o0,'and records no refused sale');
 s.click(row(a).querySelector('.font-extrabold'));assert.ok(await until(()=>s.d.querySelector(`[data-line="${a}"]`)),'a tap on the row adds it');
 assert.equal(lines(),1,'once');
 s.click(s.btn('+ إضافة قطعة أخرى'));assert.ok(await until(()=>row(b)&&s.btn('إضافة',row(b))),'back to the list');
 s.click(s.btn('إضافة',row(b)));assert.ok(await until(()=>s.d.querySelector(`[data-line="${b}"]`)),'the button adds it');
 assert.equal(lines(),2,'once, the row does not add it a second time');
 const done=[...s.d.querySelectorAll('button')].find(x=>x.textContent.includes('إتمام البيع'));
 assert.ok(done&&done.className.includes('bg-gold'),'«إتمام البيع» is the one gold button');
 s.w.close();

 // 2) المخزون: «جديد» لا رقاقة له (الاستثناءات وحدها)، وعلى الهاتف الورشة والموردون والفروع والاستيراد خلف «المزيد»، والرقائق صف واحد
 s=await screen('/app/inventory');
 assert.ok(await until(()=>s.d.querySelector(`tr[data-id="${a}"]`)),'the inventory');
 const tags=id=>[...s.d.querySelector(`tr[data-id="${id}"]`).querySelectorAll('.rounded-full')].map(x=>x.textContent);
 assert.deepEqual(tags(a),[],'a new piece has no tag');assert.deepEqual(tags(w),['عند الورشة'],'the workshop one keeps its tag');
 const more=s.btn('المزيد',s.d.querySelector('main'));assert.ok(more&&more.className.includes('md:hidden'),'«المزيد» on phones');
 const box=s.$('#inv_links');assert.ok(/(^|\s)hidden(\s|$)/.test(box.className)&&box.className.includes('md:contents'),'the links hidden on phones only');
 assert.deepEqual([...box.querySelectorAll('a')].map(x=>x.textContent),['الورشة','الموردون','الفروع','استيراد من Excel'],'the four links');
 s.click(more);assert.ok(await until(()=>!/(^|\s)hidden(\s|$)/.test(s.$('#inv_links').className)&&more.getAttribute('aria-expanded')==='true'),'«المزيد» shows them');
 const chips=s.d.querySelector('[role="group"].overflow-x-auto');assert.ok(chips&&!/(^|\s)flex-wrap(\s|$)/.test(chips.className),'the chips in one scrolling row on phones');
 s.w.close();

 console.log('app-sale-rows OK');
 srv.close();process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
