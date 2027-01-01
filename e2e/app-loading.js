// U1 (تقرير تجربة الاستخدام: ع1 وع2 وقسم «التحميل»، موافقة المالك الصريحة 2027-01-01)، في jsdom على الخادم الحقيقي من web/dist-e2e/.
// يثبت: قبل أول قراءة لبيانات المتجر هيكل (#skeleton) لا أصفار ولا «لا توجد قطع» ولا تنبيه «لم تُقرأ»، وفي البيع لا تنبيه أسعار والبحث
// جاهز، ثم تظهر الشاشة بعد القراءة؛ وحين لا اتصال بالخادم في أول فتح ينتهي الهيكل إلى التنبيه؛ وبعد 10 ثوانٍ سطر هادئ و«إعادة المحاولة»
// التي تعيد الفحص؛ وصفحة البدء في index.html قبل تحميل التطبيق.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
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
 const X=(await call('POST','/auth/register',{store_name:'مجوهرات التحميل',name:'سارة',password:'owner-pass-1',accept_legal:true})).store_id;
 const xo=await call('POST','/auth/login',{store_id:X,name:'سارة',password:'owner-pass-1'});
 const seed=(()=>{const s=mem();C.applyLogin(s,xo);return s.getItem(C.KEY)})();
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 // net: {delay: ms لطلب /state} أو {down: true} لا خادم (كل طلب يفشل)
 const screen=async(p,net={})=>{
  const raw=await (await fetch(base+p)).text(),html=raw.replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__net=net;w.fetch=async(u,o)=>{const n=w.__net;if(n.down)throw new TypeError('Failed to fetch');
    if(n.delay&&/\/state(\?|$)/.test(String(u)))await wait(n.delay);return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};
   w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);
  const text=()=>d.body.textContent,stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent===t);
  return {w,d,$,text,stored,btn,raw}};

 // 0) صفحة البدء: شعار «ذَهَب» ومؤشر داخل index.html نفسه، بلا style ولا script داخلها (CSP)
 let s=await screen('/app/inventory',{delay:1800});
 assert.ok(/<div id="root"><div id="boot" role="status" aria-label="ذَهَب"><b>ذَهَب<\/b><i><\/i><\/div><\/div>/.test(s.raw),'the boot screen in the page');
 assert.ok(!/<style/.test(s.raw),'no inline style');
 // 1) المخزون قبل القراءة: الهيكل، لا أصفار ولا «لا توجد قطع» ولا تنبيه
 assert.ok(await until(()=>s.$('#skeleton')&&s.$('#skeleton .skel')),'the skeleton after 200 ms');
 assert.equal(s.$('#skeleton').getAttribute('aria-busy'),'true');assert.equal(s.$('#skeleton').dataset.kind,'cards');
 assert.ok(!/لا توجد قطع/.test(s.text())&&!/لم تُقرأ بيانات المتجر/.test(s.text())&&!/0 قطعة/.test(s.text()),'no zeros or notice while loading: '+s.text().slice(0,300));
 assert.equal(s.$('#boot'),null,'the app replaced the boot screen');
 // ثم القراءة: الشاشة الفارغة فعلاً
 assert.ok(await until(()=>s.stored().readSid===X&&!s.$('#skeleton')),'read');
 assert.ok(await until(()=>/لا توجد قطع/.test(s.text())&&/0 قطعة/.test(s.text())),'the real empty state after the read');
 assert.ok(!/لم تُقرأ بيانات المتجر/.test(s.text()));
 s.w.close();

 // 2) البيع قبل القراءة: البحث جاهز ومركّز، وقائمة القطع هيكل، ولا تنبيه أسعار ولا «لم تُقرأ»؛ وبعد القراءة تنبيه الأسعار (لم تُدخَل فعلاً)
 s=await screen('/app/sale',{delay:1800});
 assert.ok(await until(()=>s.$('input[type=search]')&&s.$('#skeleton')),'search and the list skeleton');
 assert.equal(s.d.activeElement,s.$('input[type=search]'),'the search box has the focus at once');
 assert.ok(!/لم تُدخَل أسعار العيارات/.test(s.text())&&!/لم تُقرأ بيانات المتجر/.test(s.text()),'no price alert before the prices are read');
 assert.ok(await until(()=>s.stored().readSid===X&&!s.$('#skeleton')&&/لم تُدخَل أسعار العيارات/.test(s.text())),'after the read, the real price alert');
 s.w.close();

 // 3) أول فتح بلا خادم: ينتهي الهيكل إلى التنبيه والبيانات المحفوظة
 s=await screen('/app',{down:true});
 assert.ok(await until(()=>!s.$('#skeleton')&&/لم تُقرأ بيانات المتجر/.test(s.text()),10000),'no server: the notice, not an endless skeleton');
 // «إعادة المحاولة» تحت الهيكل لا تظهر هنا (ليس تحميلاً)؛ وعاد الخادم، فالفحص عند ظهور الصفحة يقرأ
 s.w.__net={};s.w.document.dispatchEvent(new s.w.Event('visibilitychange'));
 assert.ok(await until(()=>s.stored().readSid===X&&!/لم تُقرأ بيانات المتجر/.test(s.text()),10000),'read once the server is back');
 s.w.close();

 // 4) انتظار أطول من 10 ثوانٍ: السطر الهادئ وزر «إعادة المحاولة» الذي يعيد الفحص
 s=await screen('/app/treasury',{delay:14000});
 assert.ok(await until(()=>s.$('#skeleton')));assert.equal(s.$('#skel_slow'),null,'no slow line at first');
 assert.ok(await until(()=>s.$('#skel_slow'),12000),'the slow line after 10 s');
 assert.ok(s.$('#skel_slow').textContent.startsWith('يستغرق التحميل وقتاً أطول من المعتاد'));
 let checked=0;s.w.addEventListener('dhahab:check',()=>checked++);
 s.w.__net={};s.btn('إعادة المحاولة',s.$('#skel_slow')).dispatchEvent(new s.w.MouseEvent('click',{bubbles:true}));
 assert.equal(checked,1,'retry asks for a check');
 assert.ok(await until(()=>s.stored().readSid===X&&!s.$('#skeleton'),10000),'the retry reads');
 s.w.close();

 console.log('app-loading OK');
 srv.close();process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
