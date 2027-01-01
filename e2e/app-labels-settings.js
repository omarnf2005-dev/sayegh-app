// M3.4c.2 (docs/migration-plan.md «M3.4c: PR plan»، موافقة المالك الصريحة 2026-12-24): قسم «ملصقات الباركود» في إعدادات المتجر
// (/app/store-settings) في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/. يثبت: الإعداد يُقرأ من GET /labels بعد المزامنة إلى
// مفتاح التخزين المستقل dhahab_labels_v1 (ولا شيء منه في dhahab_client_v1)، ولا نموذج قبل قراءته، والافتراضي معطّل (40×25، تلقائي،
// 203، إزاحة 0)، وجملة الرمز لكل اختيار (QR في المقاسين الصغيرين وCode128 في 50×30)، ورفض الإزاحة بلا تقريب، وlabels.set في الطابور
// بالقيم كلها دون اتصال والنموذج يتبعه، ثم وصوله إلى الخادم وتدقيقه، وجهاز آخر يقرؤه، وغير المالك لا يرى القسم.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const LKEY='dhahab_labels_v1';
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الملصقات',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(!fn)return s.getItem(C.KEY);const o=JSON.parse(s.getItem(C.KEY));fn(o);return JSON.stringify(o)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,off=false,labels=null)=>{
  const at='/app/store-settings',html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__seen=[];w.__badLabels=false;w.fetch=(u,o)=>{if(w.__off)return Promise.reject(new TypeError('offline'));w.__seen.push(String(u));
   if(w.__badLabels&&String(u).startsWith('/labels'))return Promise.resolve(new Response(JSON.stringify({error:'BOOM',message:'عطل في الملصقات'}),{status:500,headers:{'content-type':'application/json'}}));return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};
   w.localStorage.setItem(C.KEY,seed);if(labels)w.localStorage.setItem(LKEY,labels)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const sec=()=>$('section[aria-labelledby=h_lb]');
  const save=async()=>{await wait(60);click([...sec().querySelectorAll('button')].find(b=>b.textContent==='حفظ إعداد الملصقات'))};
  const notes=()=>[...sec().querySelectorAll('[role=alert],[role=status]')].map(x=>x.textContent);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY)),lab=()=>JSON.parse(w.localStorage.getItem(LKEY)||'null');
  return {w,d,$,set,click,save,notes,stored,lab,sec,text:()=>sec().textContent};
 };
 const vals=s=>['#lb_on','#lb_size','#lb_code','#lb_dpi','#lb_dx'].map(q=>q==='#lb_on'?s.$(q).checked:s.$(q).value);

 // 1) يُقرأ بعد المزامنة إلى مفتاحه المستقل، والافتراضي معطّل
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.sec()&&s.$('#lb_on')),'the section once read');
 assert.ok(s.w.__seen.some(u=>u==='/labels'),'GET /labels after the sync');
 assert.deepEqual(s.lab(),{sid:A,settings:{on:false,size:'40x25',code:'auto',dpi:203,dx:0},printed:{}},'its own storage key, for this store');
 assert.ok(!JSON.stringify(s.stored()).includes('label_'),'nothing of it in dhahab_client_v1');
 assert.deepEqual(vals(s),[false,'40x25','auto','203','0.0'],'off by default');
 assert.deepEqual([...s.$('#lb_size').options].map(o=>[o.value,o.textContent]),[['72x10','ذيل الفأر 72×10 ملم'],['40x25','40×25 ملم'],['50x30','50×30 ملم']]);
 assert.deepEqual([...s.$('#lb_code').options].map(o=>o.value),['auto','code128','qr']);
 // 2) جملة الرمز لكل اختيار
 const sym=()=>s.$('#lb_sym').textContent;
 assert.equal(sym(),'يُطبع باركود القطعة العادي رمز QR مربّعاً بضلع 10.9 ملم، لأن Code128 لا يتّسع في هذا المقاس.');
 s.set('#lb_size','50x30');assert.ok(await until(()=>sym()==='يُطبع باركود القطعة العادي Code128 خطياً بعرض 41.3 ملم.'),'50x30: Code128');
 s.set('#lb_dpi','300');assert.ok(await until(()=>sym()==='يُطبع باركود القطعة العادي Code128 خطياً بعرض 41.9 ملم.'),'300 dpi');
 s.set('#lb_code','qr');assert.ok(await until(()=>sym()==='يُطبع باركود القطعة العادي رمز QR مربّعاً بضلع 14.7 ملم.'),'QR chosen');
 s.set('#lb_size','72x10');s.set('#lb_code','auto');assert.ok(await until(()=>/بضلع 7\.4 ملم، لأن Code128 لا يتّسع/.test(sym())),'the rat-tail');
 // 3) دون اتصال: رفض الإزاحة بلا تقريب، ثم الحفظ في الطابور
 s.w.__off=true;s.w.dispatchEvent(new s.w.Event('offline'));
 for(const v of ['0.15','3.1','-3.5','abc','','1,5']){s.set('#lb_dx',v);await s.save();assert.ok(await until(()=>s.notes().includes('الإزاحة من −3.0 إلى 3.0 ملم، برقم عشري واحد على الأكثر')),'refused '+v);assert.equal(s.stored().outbox.length,0,'nothing queued: '+v)}
 s.click(s.$('#lb_on'));s.set('#lb_size','50x30');s.set('#lb_code','code128');s.set('#lb_dpi','300');s.set('#lb_dx','-1.5');await s.save();
 assert.ok(await until(()=>s.stored().outbox.length===1),'queued');assert.ok(s.notes().includes('حُفظ إعداد الملصقات'));
 let op=s.stored().outbox[0];assert.deepStrictEqual([op.type,op.payload,op.sid],['labels.set',{on:true,size:'50x30',code:'code128',dpi:300,dx:-15},A],'every value, dx in tenths of a millimetre');
 assert.deepEqual([s.stored().auL[0].type,s.stored().auL[0].det],['إعدادات الملصقات','تفعيل ملصقات الباركود']);
 assert.deepEqual(vals(s),[true,'50x30','code128','300','-1.5'],'the form keeps it while queued');
 s.set('#lb_dx','3');await s.save();assert.ok(await until(()=>s.stored().outbox.length===2));assert.equal(s.stored().outbox[1].payload.dx,30,'3 mm: the bound');
 // 4) يُرسل حين يعود الاتصال، ويُدقَّق، والنموذج يتبع ما قُرئ
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'sent');
 assert.deepEqual((await call('GET','/labels',null,r.token)).settings,{on:true,size:'50x30',code:'code128',dpi:300,dx:30},'on the server');
 assert.ok(await until(()=>s.lab().settings.dx===30),'read back');assert.deepEqual(vals(s),[true,'50x30','code128','300','3.0']);
 const au=(await call('GET','/audit?type='+encodeURIComponent('إعدادات الملصقات'),null,r.token)).rows.map(a=>a.det);
 assert.deepEqual(au.sort(),['label_dx: -15 ← 30','labels_on: 0 ← 1 · label_size: 40x25 ← 50x30 · label_code: auto ← code128 · label_dpi: 203 ← 300 · label_dx: 0 ← -15'].sort(),'audited');s.w.close();
 // 4ب) فشل GET /labels لا يُفشل المزامنة ولا يُظهر خطأ، ويبقى آخر ما قُرئ (مراجعة المنسّق على #242)
 s=await screen(seedFor(r));assert.ok(await until(()=>s.$('#lb_on')&&s.lab()&&s.lab().settings.dx===30));
 s.w.__badLabels=true;s.set('#lb_dx','-0.5');await s.save();assert.ok(await until(()=>s.stored().outbox.length===0),'the sync went through');
 assert.ok(await until(()=>s.w.__seen.filter(u=>u==='/labels').length>=2),'GET /labels asked, and failed');await wait(150);
 assert.equal(s.lab().settings.dx,30,'the last labels read are kept');assert.ok(!/عطل في الملصقات/.test(s.d.body.textContent),'no error shown');
 assert.ok(!/دون اتصال/.test(s.d.body.textContent),'still online');
 s.w.__badLabels=false;s.w.dispatchEvent(new s.w.Event('dhahab:sync'));assert.ok(await until(()=>s.lab().settings.dx===-5),'read again once /labels answers');s.w.close();
 // 5) جهاز آخر يقرؤه، وقبل القراءة لا نموذج (الصفحة مقروءة والملصقات لا)
 s=await screen(seedFor(r,x=>{x.readSid=A}),true);await wait(300);
 assert.ok(s.sec()&&!s.$('#lb_on'),'no form before the labels are read');assert.ok(/لم يُقرأ إعداد الملصقات على هذا الجهاز بعد/.test(s.text()));
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.$('#lb_on')&&JSON.stringify(vals(s))===JSON.stringify([true,'50x30','code128','300','-0.5'])),'read: what the owner set on the other device '+(s.$('#lb_on')&&JSON.stringify(vals(s))));
 s.w.close();
 // 6) إعداد محفوظ لمتجر آخر على الجهاز لا يُعدّ قراءة لهذا المتجر
 s=await screen(seedFor(r,x=>{x.readSid=A}),true,JSON.stringify({sid:'another-store',settings:{on:true,size:'72x10',code:'qr',dpi:300,dx:5},printed:{}}));await wait(300);
 assert.ok(!s.$('#lb_on'),'another store\'s labels are not this store\'s');s.w.close();
 // 7) غير المالك لا يرى القسم
 s=await screen(seedFor(se));await wait(500);assert.equal(s.sec(),null,'not the seller');assert.ok(/المالك وحده يعدّل إعدادات المتجر/.test(s.$('main').textContent));s.w.close();
 srv.close();console.log('app-labels-settings OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
