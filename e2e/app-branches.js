// M3.9.2 (خطة M3.9، القرار 4): الفروع /app/branches في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: الفروع بعدد القطع
// المملوكة ووزنها وقيمتها بسعر اليوم (القطعة بلا سعر لعيارها لا تُحتسب، ويقال ذلك تحت الجدول، والأمانة ليست منها)، ولكل قطع الجهاز لا
// للفرع المختار، و«+ فرع» والرفض قبل الطابور برسائل الخادم وتنبيه الرمز الموجود، و«تعطيل» (لا زر للرئيسي) والمعطَّل لا يُنقل إليه، ونقل
// قطعة كـ brMove والرفض إلى الفرع نفسه، ثم الخادم، والبائع بلا شاشة، ولا كتابة قبل القراءة الأولى.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),I=require('../web/src/app/items.ts');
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
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(fn)C.update(s,fn);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name,i1=C.uid(),i9=C.uid(),iB=C.uid(),am=C.uid();
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});C.enqueue(ns,'wage.set',{origin:T,k:21,fee:5000});C.enqueue(ns,'wage.set',{origin:T,k:9,fee:4000});C.enqueue(ns,'branch.set',{id:'basra',name:'فرع البصرة'});
 C.enqueue(ns,'item.add',{item:{id:i1,name:'قلادة',w:10,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(ns,'item.add',{item:{id:i9,name:'خاتم عيار 9',w:2,k:9,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(ns,'item.add',{item:{id:iB,name:'سوار البصرة',w:5,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(ns,'amanah.add',{item_id:am,customer:'أم علي',phone:'',name:'أمانة',w:30,k:21,reason:'فحص',due:'2027-01-05'});
 assert.equal((await C.pushAll(ns,napi)).applied,8);C.enqueue(ns,'item.transfer',{item_id:iB,to:'basra'});assert.equal((await C.pushAll(ns,napi)).applied,1);
 await C.pullState(ns,napi);const S0=C.load(ns),val=id=>{const e=I.expected(S0,S0.items.find(i=>i.id===id));return e.metal+e.wage};
 assert.ok(val(i1)>10*121000,'the wage is in the value');assert.equal(I.expected(S0,S0.items.find(i=>i.id===i9)),null,'no price for 9 carat, though it has a wage');
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,url='/app/branches',off=false)=>{
  const html=(await (await fetch(base+url)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+url,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d)=>[...root.querySelectorAll('main button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,set,click,press,btn,stored,text:()=>$('main').textContent,row:id=>$(`[data-br="${id}"]`)}};
 const f=n=>Math.round(n).toLocaleString('en-US');

 // 1) المالك: الفروع وأرقامها، ولكل القطع وإن اختار فرعاً
 let s=await screen(seedFor(r,x=>{x.brSel='basra'}));assert.ok(await until(()=>s.stored().readSid===A&&s.row('basra')),'read');
 assert.equal(s.d.querySelector('nav[aria-label=الأقسام] [aria-current=page]').textContent,'المخزون','in the inventory section');
 const cells=id=>[...s.row(id).querySelectorAll('td')].map(t=>t.textContent);
 assert.ok(await until(()=>cells('main')[1]==='2'),'main: '+cells('main'));
 assert.deepEqual(cells('main').slice(0,4),['الفرع الرئيسي main','2','12 غ',f(val(i1))+' د.ع'],'the 9 carat ring is counted and weighed but has no price; the amanah is not owned');
 assert.deepEqual(cells('basra').slice(0,4),['فرع البصرة basra','1','5 غ',f(val(iB))+' د.ع'],'all items, not the chosen branch only');
 assert.ok(/1 قطعة بلا سعر لعيارها لا تُحتسب قيمتها ولا مصنعيتها، كما في الخزينة/.test(s.text()));assert.equal(s.btn('تعطيل',s.row('main')),undefined,'no disabling the main branch');
 // 2) «+ فرع»
 await s.press(s.btn('+ فرع'));assert.ok(await until(()=>s.$('#br_i')));const q0=s.stored().outbox.length;
 s.set('#br_i','ب');s.set('#br_n','فرع');await s.press(s.btn('حفظ'));assert.ok(await until(()=>s.$('#br_err')&&s.$('#br_err').textContent==='رمز الفرع حروف إنجليزية/أرقام (2–30)'));
 s.set('#br_i','najaf');s.set('#br_n','  ');await s.press(s.btn('حفظ'));assert.ok(await until(()=>s.$('#br_err').textContent==='اسم الفرع مطلوب'));assert.equal(s.stored().outbox.length,q0,'nothing queued');
 s.set('#br_i','basra');assert.ok(await until(()=>/هذا الرمز موجود: الحفظ يغيّر اسمه ويفعّله/.test(s.text())));
 s.w.__off=true;s.set('#br_i',' najaf ');s.set('#br_n',' فرع النجف ');await s.press(s.btn('حفظ'));assert.ok(await until(()=>s.row('najaf')),'added');
 let op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload],['branch.set',{id:'najaf',name:'فرع النجف'}],'as brSave');assert.equal(s.stored().auL[0].det,'فرع النجف');
 assert.deepEqual(cells('najaf').slice(1,4),['0','0 غ','0 د.ع']);assert.ok(/حُفظ الفرع فرع النجف/.test(s.text()));
 // 3) «تعطيل»: والمعطَّل لا يُنقل إليه
 await s.press(s.btn('تعطيل',s.row('basra')));assert.ok(await until(()=>/معطَّل/.test(s.row('basra').textContent)));
 op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload],['branch.set',{id:'basra',name:'فرع البصرة',active:false}],'as brTog');
 assert.deepEqual([...s.$('#mv_to').options].map(o=>o.value),['main','najaf'],'only active branches');
 await s.press(s.btn('تفعيل',s.row('basra')));assert.ok(await until(()=>!/معطَّل/.test(s.row('basra').textContent)));op=s.stored().outbox.at(-1);assert.deepEqual(op.payload,{id:'basra',name:'فرع البصرة',active:true},'enabled again');
 await s.press(s.btn('تعطيل',s.row('basra')));assert.ok(await until(()=>/معطَّل/.test(s.row('basra').textContent)));
 // 4) النقل
 assert.deepEqual([...s.$('#mv_it').options].map(o=>o.value).sort(),[i1,i9,iB].sort(),'new items (the amanah is not moved)');
 s.set('#mv_q','قلادة');assert.ok(await until(()=>s.$('#mv_it').options.length===1));assert.equal(s.$('#mv_it').options[0].textContent,'قلادة 10غ ع21 — الفرع الرئيسي');
 s.set('#mv_to','main');await s.press(s.btn('نقل'));assert.ok(await until(()=>s.$('#mv_err')&&s.$('#mv_err').textContent==='القطعة في هذا الفرع أصلاً'));
 s.set('#mv_to','najaf');await s.press(s.btn('نقل'));assert.ok(await until(()=>cells('najaf')[1]==='1'),'moved');
 op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload],['item.transfer',{item_id:i1,to:'najaf'}],'as brMove');assert.equal(s.stored().auL[0].det,'قلادة: main ← najaf');
 assert.deepEqual(cells('main').slice(1,4),['1','2 غ','0 د.ع']);assert.ok(/تم النقل إلى فرع النجف/.test(s.text()));
 s.set('#mv_q','لا شيء');assert.ok(await until(()=>/لا قطعة جديدة أو كسر تطابق البحث/.test(s.text())));assert.ok(s.btn('نقل').disabled);
 // 5) إلى الخادم
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'sent');
 const st=await call('GET','/state',null,r.token);assert.deepEqual(st.branches.map(b=>[b.id,b.active]),[['main',true],['basra',false],['najaf',true]]);
 assert.equal(st.items.find(i=>i.id===i1).branch,'najaf','on the server');s.w.close();
 // 6) البائع، وقبل القراءة الأولى
 s=await screen(seedFor(sl));assert.ok(await until(()=>/الفروع للمالك\./.test(s.text())));s.w.close();
 s=await screen(seedFor(r,x=>{x.br=[{id:'main',name:'الفرع الرئيسي',active:true},{id:'najaf',name:'فرع النجف',active:true}]}),'/app/branches',true);
 assert.ok(await until(()=>/لم تُقرأ بيانات المتجر على هذا الجهاز بعد/.test(s.text())&&s.row('najaf')));
 assert.equal(s.btn('+ فرع'),undefined);assert.equal(s.btn('تعطيل'),undefined);assert.equal(s.btn('نقل'),undefined,'no writing before the first read');s.w.close();
 srv.close();console.log('app-branches OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
