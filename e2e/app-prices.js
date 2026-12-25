// M3.2.1 (خطة M3.2): شاشة سعر اليوم (/app/prices) في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/ (تفشل إن غابت). يثبت:
// تنبيه غياب العيارات الإلزامية، وتحقّق savePr (الإلزامي، وغير الصالح، والكسر مرفوض بلا تقريب)، وprice.set في الطابور بشكل core.js (الحمولة واسم السجل
// وتفصيله) مع التحديث المحلي (prices وptk وpt وph)، ثم وصوله إلى الخادم، والأسعار بالغرام والمثقال (mithqal_g)، وتنبيه السعر القديم،
// والمخطط والسجل، وأن غير المالك يرى بلا نموذج تعديل، وشريحة السعر في الترويسة، وبطاقة «الإدارة»، ورابط القديمة.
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الأسعار',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 const seedFor=(x,f)=>{const s=mem();C.applyLogin(s,x);if(f)C.update(s,f);return s.getItem(C.KEY)};
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(seed,off)=>{
  const html=(await (await fetch(base+'/app/prices')).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+'/app/prices',runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=!!off;w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')&&$('h1').textContent==='سعر اليوم'),'rendered');await wait(100);// تُربط مستمعات React (useEffect) بعد الرسم
  const type=(q,v)=>{const el=$(q);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const submit=()=>click(d.querySelector('main button[type=submit]'));
  const alerts=()=>[...d.querySelectorAll('main [role=alert]')].map(x=>x.textContent);
  const notes=()=>[...d.querySelectorAll('main [role=status]')].map(x=>x.textContent);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  return {w,d,$,type,click,submit,alerts,notes,stored,text:()=>$('main').textContent}};

 // 1) بلا أسعار، ودون اتصال (فيبقى ما يُكتب في الطابور ليُفحص)
 let s=await screen(seedFor(r),true);
 assert.ok(s.alerts().some(a=>/لم تُدخَل أسعار العيارات الإلزامية \(24 و21 و18\) بعد/.test(a)),'missing required');
 assert.ok(/لم تُدخَل أسعار بعد/.test(s.text()));
 assert.deepEqual([...s.d.querySelectorAll('main form input')].map(i=>i.id),['p24','p22','p21','p18','p14','p9'],'the karats, as CAR reversed');
 assert.ok(/عيار 21 \(د.ع\/غرام\) \* إلزامي/.test(s.$('label[for=p21]').textContent));assert.ok(/اختياري/.test(s.$('label[for=p22]').textContent));
 s.type('#p24','148000');s.submit();assert.ok(await until(()=>s.alerts().includes('سعر عيار 18 إلزامي')),'18 first, in the order of CAR');
 s.type('#p18','111000');s.submit();assert.ok(await until(()=>s.alerts().includes('سعر عيار 21 إلزامي')),'21 required');
 s.type('#p21','-5');s.submit();assert.ok(await until(()=>s.alerts().includes('سعر عيار 21 غير صالح')),'21 invalid');
 s.type('#p21','0.4');s.submit();assert.ok(await until(()=>s.alerts().includes('سعر عيار 21 يجب أن يكون عدداً صحيحاً بالدينار')),'a fraction is refused, not rounded');
 s.type('#p21','129500.6');s.submit();assert.ok(await until(()=>s.alerts().includes('سعر عيار 21 يجب أن يكون عدداً صحيحاً بالدينار')),'no rounding');
 s.type('#p21','9007199254740993');s.submit();assert.ok(await until(()=>s.alerts().includes('سعر عيار 21 يجب أن يكون عدداً صحيحاً بالدينار')),'above 2^53');
 s.type('#p21','0');s.submit();assert.ok(await until(()=>s.alerts().includes('سعر عيار 21 غير صالح')),'zero');
 assert.equal(s.stored().outbox.length,0,'nothing queued yet');
 s.type('#p21','129501');s.type('#p14','-3');s.submit();
 assert.ok(await until(()=>s.alerts().includes('سعر عيار 14 غير صالح')),'optional but invalid');
 s.type('#p14','');s.submit();
 assert.ok(await until(()=>s.stored().outbox.length===1),'queued');
 let st=s.stored(),op=st.outbox[0];
 assert.deepEqual([op.type,op.payload,op.sid],['price.set',{prices:{18:111000,21:129501,24:148000}},A],'the payload as savePr, optional karats left out');
 assert.deepEqual([st.auL[0].type,st.auL[0].det],['تحديث سعر','24: 148,000 · 21: 129,501 · 18: 111,000'],'the device log as enq');
 assert.deepEqual(st.prices,{18:111000,21:129501,24:148000});assert.ok(st.pt>0&&st.ptk['21']===st.pt&&st.ptk['24']===st.pt&&!st.ptk['22'],'ptk and pt');
 assert.deepEqual([st.ph[0].by,st.ph[0].source,st.ph[0].prices],['أحمد','manual',{18:111000,21:129501,24:148000}],'the history row');
 assert.ok(await until(()=>[...s.d.querySelectorAll('main [role=status]')].some(x=>x.textContent==='تم التحديث')),'ok');
 assert.ok(/مثقال 647,505/.test(s.text()),'mithqal at 5 g');assert.equal(s.alerts().length,0,'no alert now');assert.ok(!s.notes().some(a=>/لم يُحدَّث/.test(a)),'not stale: updated today');
 // يُرسل حين يعود الاتصال
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));
 assert.ok(await until(()=>s.stored().outbox.length===0),'sent');
 assert.equal((await call('GET','/state',null,r.token)).prices['21'],129501,'on the server');
 // ومع الاتصال تُرسل بعد الحفظ مباشرة، لا عند المزامنة الدورية
 s.type('#p21','130500');s.submit();assert.ok(await until(()=>s.stored().outbox.length===0&&s.stored().prices['21']===130500,3000),'sent right after saving');
 assert.ok(await until(async()=>(await call('GET','/state',null,r.token)).prices['21']===130500,3000),'on the server');s.w.close();

 // 2) وزن المثقال من الإعدادات، والسعر القديم، والمخطط والسجل
 const old=Date.now()-3*864e5;
 const ph=[{t:Date.now()-1*864e5,by:'أحمد',source:'manual',prices:{21:130000,18:111000,24:148000}},{t:Date.now()-2*864e5,by:'أحمد',source:'api',prices:{21:128000}}];
 for(let i=0;i<9;i++)ph.push({t:Date.now()-(8+i)*864e5,by:'أ',source:'manual',prices:{21:120000+i}});
 s=await screen(seedFor(r,x=>{x.prices={18:111000,21:130000,24:148000};x.ptk={18:old,21:old,24:old};x.pt=old;x.st={...x.st,mithqal_g:4.25};x.ph=ph}),true);
 assert.ok(s.notes().some(a=>/سعر اليوم لم يُحدَّث \(آخر تحديث/.test(a)),'stale');
 assert.ok(/مثقال 552,500/.test(s.text()),'mithqal from the settings');
 assert.equal(s.$('#p21').value,'130000','the fields from the stored prices');
 // ما تقرؤه المزامنة يظهر في الحقول ما لم يبدأ المالك الكتابة، ولا يمحو ما كتبه
 const put=fn=>{const x=JSON.parse(s.w.localStorage.getItem(C.KEY));fn(x);s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))};
 put(x=>{x.prices['21']=131000});assert.ok(await until(()=>s.$('#p21').value==='131000'),'follows the store while untouched');
 s.type('#p18','112000');put(x=>{x.prices['21']=132000});await wait(150);
 assert.deepEqual([s.$('#p21').value,s.$('#p18').value],['131000','112000'],'keeps what was typed');
 assert.ok(/آخر تحديث: .* \(يدوي — أحمد\)/.test(s.text()));
 assert.ok(s.$('svg[role=img] polyline'),'the 7-day chart');assert.ok(/من 128,000 إلى 130,000 د.ع/.test(s.text()));
 const sel=s.$('#pc');sel.value='24';sel.dispatchEvent(new s.w.Event('change',{bubbles:true}));
 assert.ok(await until(()=>/لا بيانات كافية لآخر 7 أيام/.test(s.text())),'one point is not enough');
 assert.equal(s.d.querySelectorAll('section[aria-labelledby=hs] li').length,8,'the last 8');
 assert.ok(/تلقائي/.test(s.$('section[aria-labelledby=hs]').textContent));s.w.close();

 // عيار إلزامي واحد ناقص يكفي للتنبيه، وآخر تحديث تلقائي
 s=await screen(seedFor(r,x=>{x.prices={21:130000,24:148000};x.ph=[{t:Date.now(),by:'IQWealth',source:'api',prices:{21:130000,24:148000}}]}),true);
 assert.ok(s.alerts().some(a=>/لم تُدخَل أسعار العيارات الإلزامية/.test(a)),'one required karat missing');
 assert.ok(/آخر تحديث: .* \(تلقائي — IQWealth\)/.test(s.text()),'the last update: automatic');s.w.close();

 // 3) البائع: يرى الأسعار بلا نموذج
 await call('POST','/users',{name:'بائع',role:'seller',password:'seller-pass-1'},r.token);
 const sr=await call('POST','/auth/login',{store_id:A,name:'بائع',password:'seller-pass-1'});
 s=await screen(seedFor(sr));assert.ok(await until(()=>/129,501/.test(s.text())),'the seller sees the prices');
 assert.equal(s.$('main form'),null,'no form');assert.ok(/المالك وحده يعدّل الأسعار/.test(s.text()));s.w.close();
 // 4) شريحة السعر في الترويسة تفتح الشاشة، وبطاقتها في «الإدارة» للجميع، وبطاقات القديمة للمالك وحده
 s=await screen(seedFor(sr));const chip=[...s.d.querySelectorAll('header a')].find(a=>/عيار 21/.test(a.textContent));
 assert.equal(chip&&chip.getAttribute('href'),'/app/prices','the header chip links the prices screen');s.w.close();
 const hub=async seed=>{const h=await screen(seed);h.click([...h.d.querySelectorAll('nav a')].find(a=>a.textContent==='الإدارة'));
  assert.ok(await until(()=>h.$('h1').textContent==='الإدارة'),'the hub');return h};
 let h=await hub(seedFor(sr));assert.ok([...h.d.querySelectorAll('main a')].some(a=>a.getAttribute('href')==='/app/prices'),'the seller sees the prices card');
 assert.ok(!/الأجور والمنشأ/.test(h.text()),'the seller does not see the owner cards');h.w.close();
 h=await hub(seedFor(r));assert.ok(/الأجور والمنشأ/.test(h.text()),'the owner does');h.w.close();
 // 5) رابط الشاشة الجديدة في سعر اليوم بالقديمة
 const o=await JSDOM.fromURL(base+'/old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,x)=>fetch(new URL(u,base+'/'),x);w.localStorage.setItem(C.KEY,seedFor(r))}});
 assert.ok(await until(()=>o.window.eval('!!D.auth&&!syncing')),'old app logged in');
 o.window.eval("view='pr';render()");assert.ok(await until(()=>o.window.document.querySelector('#nwp a')),'the link in the old prices');
 assert.equal(o.window.document.querySelector('#nwp a').getAttribute('href'),'/app/prices');o.window.close();
 console.log('APP PRICES OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
