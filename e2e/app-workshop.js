// M3.5.3 (خطة M3.5): شاشة الورشة /app/workshop في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: القراءة من /ops/overview
// عند الفتح، والورش بوسومها ورابط البوابة للمالك، والأوامر بحالتها وتأخّرها، والمستلَم بالهدر والأجرة والتكلفة، والتقييم؛ وورشة جديدة وأمراً
// جديداً (القطع أو الوزن الداخل) دون اتصال ثم الخادم ورقمه بعد القراءة؛ و«قيد التصنيع» و«جاهز»؛ والاستلام بحساب الهدر والتكلفة كما calc()
// والأجرة الكسرية مرفوضة قبل الطابور ثم الخادم؛ ورابط القطعة إلى المخزون؛ وخطأ القراءة؛ والمحاسب يرى الأوامر وتكلفتها بلا أزرار، والبائع
// لا يقرأ الورشة ولا شاشة له، ولا كتابة قبل القراءة الأولى.
// ومنذ P4-U.4 «إرسال الأمر عبر واتساب» و«تذكير الورشة عبر واتساب» للمالك (النص من القالب، والوصف وإلا أسماء القطع، والوزن والعيار والموعد،
// والرقم رقم الورشة المحفوظ، ورسالة حية واحدة، والتذكير للمتأخر وحده، والورشة بلا رقم مرفوضة قبل الطابور، ثم الخادم بالورشة في الصف).
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),WK=require('../web/src/app/workshop.ts'),{TPL_DEF}=require('../web/src/app/templates.ts'),{g}=require('../web/src/app/items.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const ymd=t=>{const d=new Date(t);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الورشة',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const org=(await call('GET','/state',null,r.token)).origins[0].name,day=864e5,now=Date.now();
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121500,24:141000}});C.enqueue(ns,'settings.set',{stamp_fee:2500,waste_max_pct:4});
 const w1=C.uid(),w0=C.uid(),ids={a:C.uid(),b:C.uid(),c:C.uid()},o1=C.uid(),o2=C.uid(),o3=C.uid();
 C.enqueue(ns,'workshop.set',{id:w1,name:'ورشة أبو علي',phone:'9647701234567'});C.enqueue(ns,'workshop.set',{id:w0,name:'ورشة مغلقة',phone:''});C.enqueue(ns,'workshop.set',{id:w0,name:'ورشة مغلقة',phone:'',active:false});
 for(const [k,name,w] of [['a','خاتم للصهر',4.5],['b','سلسلة للتصليح',5.5]])C.enqueue(ns,'item.add',{item:{id:ids[k],name,w,k:21,origin:org,stamped:true,status:'جديد',note:''}});
 C.enqueue(ns,'scrap.buy',{w:3,k:18,price:90000,received:true}); // قطعة كسر عيار 18
 const sent=C.uid();C.enqueue(ns,'item.add',{item:{id:sent,name:'طقم مرسل',w:6,k:21,origin:org,stamped:true,status:'جديد',note:''}});
 C.enqueue(ns,'workorder.create',{id:o1,workshop_id:w1,due:ymd(now-3*day),w_expected:5.9,descr:'تصليح',item_ids:[sent]});
 C.enqueue(ns,'workorder.create',{id:o2,workshop_id:w1,due:ymd(now+5*day),w_expected:19,descr:'سلسلتان',w_in:20,k:21});C.enqueue(ns,'workorder.status',{id:o2,status:'ready'});
 C.enqueue(ns,'workorder.create',{id:o3,workshop_id:w1,due:ymd(now+9*day),w_expected:9,descr:'',w_in:10,k:21});
 C.enqueue(ns,'workorder.receive',{id:o3,items:[{id:C.uid(),name:'أساور',w:9.5,k:21,origin:org,stamped:true}],fee:12000}); // 5% lost: above 3
 const pr=await C.pushAll(ns,napi);assert.equal(pr.rejected.length,0,JSON.stringify(pr));
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,at='/app/workshop',off=false)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__opsFail=false;w.__calls=[];w.__copied=null;
   Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async t=>{w.__copied=t}},configurable:true});
   w.fetch=(u,o)=>{w.__calls.push(String(u));if(w.__off)return Promise.reject(new TypeError('offline'));
    if(w.__opsFail&&String(u).includes('/ops/overview'))return Promise.resolve(new Response(JSON.stringify({error:'X',message:'خطأ تجريبي'}),{status:500,headers:{'content-type':'application/json'}}));
    return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const row=id=>$(`li[data-wo="${id}"]`),wsRow=id=>$(`li[data-ws="${id}"]`);
  const online=()=>{w.__off=false;w.dispatchEvent(new w.Event('online'))};
  return {w,d,$,set,click,press,btn,stored,row,wsRow,online,text:()=>$('main').textContent}};

 // 1) المالك: القراءة عند الفتح، والورش والأوامر والمستلَم والتقييم
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.stored()._t_ops&&s.row(o3)),'read');
 assert.equal(s.$('h1').textContent,'الورشة والهدر والتكاليف');assert.ok(s.w.__calls.some(u=>u.includes('/ops/overview')));
 assert.ok(/آخر تحديث \d\d:\d\d/.test(s.text()),'the last read');
 assert.ok(s.text().includes('الورش (2)'));const ws1=s.wsRow(w1).textContent,ws0=s.wsRow(w0).textContent;
 assert.ok(ws1.includes('ورشة أبو علي')&&ws1.includes('9647701234567')&&!ws1.includes('معطَّلة'),ws1);assert.ok(ws0.includes('معطَّلة'));
 await s.press(s.btn('نسخ رابط بوابة الورشة',s.wsRow(w1)));const tok=(await call('GET','/ops/overview',null,r.token)).workshops.find(x=>x.id===w1).token;
 assert.ok(await until(()=>s.w.__copied===base+'/w/'+tok&&/تم النسخ/.test(s.text())),'the portal link, copied');
 const l1=s.row(o1).textContent,l2=s.row(o2).textContent,l3=s.row(o3).textContent;
 assert.ok(/^W/.test(s.row(o1).querySelector('b').textContent)&&l1.includes('ورشة أبو علي')&&l1.includes('جديد')&&l1.includes('متأخر')&&l1.includes('داخل 6غ ع21 · متوقع 5.9غ · تسليم '+ymd(now-3*day)+' تصليح'),l1);
 assert.ok(l2.includes('جاهز للاستلام')&&!l2.includes('متأخر'),l2);
 assert.ok(l3.includes('مُستلَم')&&l3.includes('خرج 9.5غ · هدر 0.5غ (5%)')&&l3.includes('هدر مرتفع')&&l3.includes('أجرة 12,000 · تكلفة كلية 1,229,500 د.ع'),l3);
 assert.equal(s.row(o3).querySelectorAll('button').length,0,'no buttons on a received order');
 assert.deepEqual([...s.row(o1).querySelectorAll('button')].map(b=>b.textContent),['قيد التصنيع','جاهز','استلام','إرسال الأمر عبر واتساب','تذكير الورشة عبر واتساب'],'and since P4-U.4 the two WhatsApp buttons on a late order');
 const ev=[...s.d.querySelectorAll('section[aria-labelledby="wk_et"] tbody tr')].map(t=>[...t.children].map(c=>c.textContent));
 assert.deepEqual(ev,[['ورشة أبو علي','3','1','5%','0.5','0%','فوق الحد'],['ورشة مغلقة','0','0','—','0','—','']],JSON.stringify(ev));assert.ok(s.text().includes('حد الهدر المسموح 4%'),'the limit from the settings');
 // اسم القطعة المرسلة رابط إلى تفاصيلها
 const a=s.row(o1).querySelector('a');assert.equal(a.getAttribute('href'),'/app/inventory?id='+sent);
 s.click(a);assert.ok(await until(()=>s.w.location.pathname==='/app/inventory'&&s.$('[role=dialog]')&&/طقم مرسل/.test(s.$('[role=dialog]').textContent)),'the piece opens');s.w.close();

 // 2) ورشة جديدة دون اتصال، ثم الخادم
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored()._t_ops&&s.row(o2)));s.w.__off=true;
 await s.press(s.btn('+ ورشة'));assert.ok(await until(()=>s.$('#ws_n')));await s.press(s.btn('حفظ'));
 assert.ok(await until(()=>s.$('#ws_err')&&s.$('#ws_err').textContent==='اسم الورشة مطلوب'));assert.equal(s.stored().outbox.length,0,'nothing queued');
 s.set('#ws_n','  ورشة النجف ');s.set('#ws_p','123');await s.press(s.btn('حفظ'));assert.ok(await until(()=>s.$('#ws_err')?.textContent==='رقم الهاتف غير صالح'));
 s.set('#ws_p','0770 111 2233');await s.press(s.btn('حفظ'));assert.ok(await until(()=>/تم حفظ الورشة/.test(s.text())&&!s.$('#ws_n')));
 let op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload.name,op.payload.phone],['workshop.set','ورشة النجف','9647701112233']);
 assert.ok(s.text().includes('الورش (3)')&&s.wsRow(op.payload.id).textContent.includes('بانتظار المزامنة'),'shown at once');const nw=op.payload.id;
 s.online();assert.ok(await until(()=>!s.stored().outbox.length&&s.wsRow(nw)&&!s.wsRow(nw).textContent.includes('بانتظار'),12000),'sent and read back');

 // 3) أمر جديد: الافتراضيات، والقطع، والرفض، ودون اتصال ثم رقمه
 s.w.__off=true;await s.press(s.btn('+ أمر شغل'));assert.ok(await until(()=>s.$('#wo_ws')));
 assert.deepEqual([[...s.$('#wo_ws').options].map(o=>o.textContent),s.$('#wo_due').value,s.$('#wo_k').value],[['ورشة أبو علي','ورشة النجف'],ymd(Date.now()+7*day),'21'],'active workshops only, due in seven days, carat 21');
 const lis=[...s.d.querySelectorAll('#wk_no li')].map(l=>l.textContent);assert.ok(lis.some(t=>t.includes('خاتم للصهر'))&&lis.some(t=>t.includes('كسر · 3غ · ع18'))&&!lis.some(t=>t.includes('طقم مرسل')),'new and scrap pieces, not the one at the workshop');
 await s.press(s.btn('إصدار الأمر'));assert.ok(await until(()=>s.$('#wo_err')?.textContent==='أدخل الوزن المتوقع'));
 const box=name=>[...s.d.querySelectorAll('#wk_no li')].find(l=>l.textContent.includes(name)).querySelector('input');
 s.click(box('خاتم للصهر'));s.click(box('· ع18 ·'));assert.ok(await until(()=>!s.$('#wo_win')&&/المحدَّد: 2 قطعة · 7.5 غ/.test(s.text())),'the weight from the pieces');
 s.set('#wo_ex','7');await s.press(s.btn('إصدار الأمر'));assert.ok(await until(()=>s.$('#wo_err')?.textContent==='القطع المرسلة بعيارات مختلفة — أرسلها بأمرين'));
 s.click(box('· ع18 ·'));s.click(box('سلسلة للتصليح'));s.set('#wo_ex','9.9');s.set('#wo_d','  صهر وسبك ');assert.equal(s.stored().outbox.length,0,'nothing queued yet');
 await s.press(s.btn('إصدار الأمر'));assert.ok(await until(()=>/أُرسل الأمر/.test(s.text())&&!s.$('#wo_ws')));
 op=s.stored().outbox.at(-1);assert.deepEqual({...op.payload,id:0},{id:0,workshop_id:w1,due:ymd(Date.now()+7*day),w_expected:9.9,descr:'صهر وسبك',item_ids:[ids.a,ids.b]});const no=op.payload.id;
 assert.ok(s.stored().items.filter(i=>[ids.a,ids.b].includes(i.id)).every(i=>i.status==='عند الورشة'),'the pieces are at the workshop');
 assert.ok(s.row(no).textContent.includes('بانتظار الترقيم')&&s.row(no).textContent.includes('بانتظار المزامنة')&&s.row(no).textContent.includes('داخل 10غ ع21'),s.row(no).textContent);
 assert.ok([...s.row(no).querySelectorAll('button')].every(b=>b.disabled),'no status or receipt before it is sent');
 // بالوزن الداخل
 await s.press(s.btn('+ أمر شغل'));assert.ok(await until(()=>s.$('#wo_win')));s.set('#wo_win','12.25');s.set('#wo_k','18');s.set('#wo_ex','12');await s.press(s.btn('إصدار الأمر'));
 assert.ok(await until(()=>s.stored().outbox.at(-1).payload.w_in===12.25));assert.deepEqual([s.stored().outbox.at(-1).payload.k,s.stored().outbox.at(-1).payload.item_ids],[18,undefined]);const nb=s.stored().outbox.at(-1).payload.id;
 s.online();assert.ok(await until(()=>!s.stored().outbox.length&&/^W/.test(s.row(no)?.querySelector('b').textContent||'')&&/^W/.test(s.row(nb)?.querySelector('b').textContent||''),12000),'numbered once read');
 assert.ok(!s.row(no).textContent.includes('بانتظار'));

 // 4) الحالة، والاستلام بحسابه
 s.w.__off=true;await s.press(s.btn('قيد التصنيع',s.row(no)));assert.ok(await until(()=>s.row(no).textContent.includes('قيد التصنيع')&&s.stored().outbox.at(-1)?.type==='workorder.status'));
 assert.deepEqual(s.stored().outbox.at(-1).payload,{id:no,status:'in_production'});
 await s.press(s.btn('استلام',s.row(o2)));assert.ok(await until(()=>s.$('#wk_rv')));const rv=s.$('#wk_rv');
 assert.ok(rv.textContent.includes('داخل 20غ عيار 21 · متوقع 19غ'));assert.equal(s.$('#rv_o0').value,org,'the first origin in use');
 s.set('#rv_n0','سلسلة');s.set('#rv_w0','9.4');await s.press(s.btn('+ قطعة',rv));assert.ok(await until(()=>s.$('#rv_n1')));s.set('#rv_n1','خاتم');s.set('#rv_w1','9.8');s.set('#rv_s1','0');s.set('#rv_fee','15000.5');
 const sum=()=>[...s.$('#rv_sum').children].map(c=>c.lastElementChild.textContent);
 const k=WK.calc({st:{stamp_fee:2500,waste_max_pct:4}},{w_in:20,gp_in:121500},[{w:'9.4'},{w:'9.8'}],'15000');
 assert.ok(await until(()=>sum()[0]==='19.2 غ'),sum().join('|'));assert.deepEqual(sum(),['19.2 غ','0.8 غ (4%)','2,430,000','2,435,000 د.ع'],'at the limit (4%), not above; a fee with a fraction does not count');
 s.set('#rv_w1','10.9');assert.ok(await until(()=>sum()[1]==='0 غ (0%)'&&/الوزن الخارج أكبر من الداخل/.test(s.$('#wk_rv').textContent)),'more out than in');
 s.set('#rv_w1','9.7');assert.ok(await until(()=>sum()[1]==='0.9 غ (4.5%) ⚠ فوق الحد'&&!/الوزن الخارج أكبر من الداخل/.test(s.$('#wk_rv').textContent)),'above the limit');s.set('#rv_w1','9.8');
 await s.press(s.btn('تأكيد الاستلام'));assert.ok(await until(()=>s.$('#rv_err')?.textContent==='أجرة الورشة غير صالحة'));assert.ok(!s.stored().outbox.some(o=>o.type==='workorder.receive'),'refused before the queue');
 s.set('#rv_fee','15000');assert.ok(await until(()=>sum()[3]==='2,450,000 د.ع'&&k.total===2450000));
 await s.press(s.btn('تأكيد الاستلام'));assert.ok(await until(()=>/أُرسل الاستلام/.test(s.text())&&!s.$('#wk_rv')));
 op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload.id,op.payload.fee,op.payload.items.map(i=>[i.name,i.w,i.k,i.origin,i.stamped])],['workorder.receive',o2,15000,[['سلسلة',9.4,21,org,true],['خاتم',9.8,21,org,false]]]);
 assert.ok(s.row(o2).textContent.includes('الاستلام بانتظار المزامنة'));
 s.online();assert.ok(await until(()=>!s.stored().outbox.length&&s.row(o2).textContent.includes('مُستلَم')&&s.row(o2).textContent.includes('تكلفة كلية 2,450,000 د.ع'),12000),'received in the server, the same cost');
 assert.ok(s.stored().items.some(i=>i.name==='خاتم'&&i.status==='جديد'&&!i.stamped),'the piece is in the inventory');
 // خطأ القراءة: رسالته، ويبقى آخر ما قُرئ
 s.w.__opsFail=true;await s.press(s.btn('↻ تحديث'));assert.ok(await until(()=>/تعذّر التحميل: خطأ تجريبي/.test(s.text())&&s.row(o2)));s.w.close();

 // 5) المحاسب يرى ولا يكتب، والبائع لا شاشة له ولا قراءة، ولا كتابة قبل القراءة الأولى
 s=await screen(seedFor(ac));assert.ok(await until(()=>s.stored().readSid===A&&s.stored()._t_ops&&s.row(o3)),'the accountant reads it');
 assert.ok(s.row(o3).textContent.includes('تكلفة كلية 1,229,500 د.ع'),'with the cost');
 assert.equal(s.btn('+ ورشة'),undefined);assert.equal(s.btn('+ أمر شغل'),undefined);assert.equal(s.d.querySelectorAll('li[data-wo] button, li[data-ws] button').length,0,'no buttons, no portal link');s.w.close();
 s=await screen(seedFor(se));await wait(600);assert.ok(/الورشة للمالك والمحاسب/.test(s.text())&&!s.row(o1));
 assert.ok(!s.w.__calls.some(u=>u.includes('/ops/overview')),'the seller does not ask for it');s.w.close();
 // قراءة الورشة بلا قراءة المتجر، وقراءة المتجر بلا الورشة: لا كتابة في أيٍّ منهما (قاعدة الشاشات)
 const opsNow=(await call('GET','/ops/overview',null,r.token));
 const seedWith=(x,fn)=>{const o=JSON.parse(seedFor(x));fn(o);return JSON.stringify(o)};
 for(const [why,fn] of [['the workshop read, not the store',o=>{o.ops=opsNow;o._t_ops=Date.now()}],['the store read, not the workshop',o=>{o.readSid=A;o.items=[]}]]){
  s=await screen(seedWith(r,fn),'/app/workshop',true);await wait(300);
  assert.equal(s.btn('+ أمر شغل'),undefined,'no writing: '+why);assert.equal(s.d.querySelectorAll('li[data-wo] button').length,0,why);s.w.close();
 }
 // المحاسب لا يرى رابط البوابة ولو بقي في التخزين
 s=await screen(seedWith(ac,o=>{o.readSid=A;o.ops=opsNow;o._t_ops=Date.now()}),'/app/workshop',true);await wait(300);
 assert.ok(s.wsRow(w1)&&opsNow.workshops.find(x=>x.id===w1).token,'the token is stored');assert.equal(s.btn('نسخ رابط بوابة الورشة',s.wsRow(w1)),undefined,'no portal link for the accountant');s.w.close();
 s=await screen(seedFor(r),'/app/workshop',true);await wait(300);
 assert.ok(/لم تُقرأ بيانات المتجر على هذا الجهاز بعد/.test(s.text())&&/لم تُحمَّل البيانات بعد/.test(s.text()));assert.equal(s.btn('+ أمر شغل'),undefined,'no writing before the first read');s.w.close();

 // «الورشة» في ترويسة المخزون للمالك والمحاسب، لا للبائع (M3.5.4)
 for(const [who,x,has] of [['owner',r,true],['accountant',ac,true],['seller',se,false]]){
  s=await screen(seedFor(x),'/app/inventory');assert.ok(await until(()=>s.$('h1')&&s.$('h1').textContent==='المخزون'));await wait(200);
  const a=[...s.d.querySelectorAll('main a')].find(l=>l.textContent==='الورشة');
  if(has)assert.equal(a&&a.getAttribute('href'),'/app/workshop','the workshop link: '+who);else assert.equal(a,undefined,'no workshop link: '+who);
  if(who==='owner'){a.dispatchEvent(new s.w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));assert.ok(await until(()=>s.w.location.pathname==='/app/workshop'&&s.$('h1').textContent.startsWith('الورشة')),'it opens the workshop');}
  s.w.close();
 }


 // P4-U.4: واتساب إلى الورشة للمالك
 {const w2=C.uid(),oa=C.uid(),ob=C.uid(),oc=C.uid(),it=C.uid();
  C.enqueue(ns,'workshop.set',{id:w2,name:'ورشة بلا رقم',phone:''});C.enqueue(ns,'item.add',{item:{id:it,name:'قرط للتصليح',w:2.25,k:21,origin:org,stamped:true,status:'جديد',note:''}});
  C.enqueue(ns,'workorder.create',{id:oa,workshop_id:w1,due:ymd(now-2*day),w_expected:2.2,descr:'',item_ids:[it]});
  C.enqueue(ns,'workorder.create',{id:ob,workshop_id:w1,due:ymd(now+4*day),w_expected:7,descr:'خواتم',w_in:7.5,k:18});
  C.enqueue(ns,'workorder.create',{id:oc,workshop_id:w2,due:ymd(now+4*day),w_expected:1,descr:'x',w_in:1,k:21});
  const q=await C.pushAll(ns,napi);assert.equal(q.rejected.length,0,JSON.stringify(q));
  s=await screen(seedFor(r));assert.ok(await until(()=>s.stored()._t_ops&&s.row(oc)),'read');
  const opened=[];s.w.open=u=>{opened.push(u)};
  const wa=(id,t)=>s.btn(t,s.row(id)),ord='إرسال الأمر عبر واتساب',rem='تذكير الورشة عبر واتساب';
  assert.ok(wa(oa,ord)&&wa(oa,rem),'late: both');assert.ok(wa(ob,ord)&&!wa(ob,rem),'not late: the order alone');assert.ok(!wa(o3,ord)&&!wa(o3,rem),'none on a received order');
  const O=id=>s.stored().ops.orders.find(x=>x.id===id),stn=s.stored().st.name,A0=O(oa),B0=O(ob);
  const n0=s.stored().outbox.length;s.w.__off=true;await s.press(wa(oa,ord));assert.ok(await until(()=>/فُتح واتساب والرسالة جاهزة/.test(s.text())));
  let x=s.stored().outbox.slice(n0);assert.deepEqual(x.map(o=>o.type),['wa.queue','wa.mark']);
  const want=TPL_DEF.wo_order.replace('{الورشة}','ورشة أبو علي').replace('{المتجر}',stn).replace('{الرقم}',A0.no).replace('{الوصف}','قرط للتصليح').replace('{الوزن}',g(2.25)).replace('{العيار}','21').replace('{التاريخ}',ymd(now-2*day));
  assert.deepEqual({...x[0].payload,id:0},{id:0,phone:'9647701234567',text:want,kind:'wo_order',ref:oa},'no description: the pieces\' names');assert.equal(opened.at(-1),'https://wa.me/9647701234567?text='+encodeURIComponent(want));
  await s.press(wa(oa,ord));assert.ok(await until(()=>/فُتحت الرسالة المجهّزة من قبل/.test(s.text())));assert.equal(s.stored().outbox.length,n0+2,'one live message');
  await s.press(wa(ob,ord));assert.ok(await until(()=>s.stored().outbox.length===n0+4));
  assert.equal(s.stored().outbox[n0+2].payload.text,TPL_DEF.wo_order.replace('{الورشة}','ورشة أبو علي').replace('{المتجر}',stn).replace('{الرقم}',B0.no).replace('{الوصف}','خواتم').replace('{الوزن}',g(7.5)).replace('{العيار}','18').replace('{التاريخ}',ymd(now+4*day)));
  await s.press(wa(oa,rem));assert.ok(await until(()=>s.stored().outbox.length===n0+6));
  assert.deepEqual([s.stored().outbox[n0+4].payload.kind,s.stored().outbox[n0+4].payload.text],['wo_late',TPL_DEF.wo_late.replace('{الورشة}','ورشة أبو علي').replace('{المتجر}',stn).replace('{الرقم}',A0.no).replace('{التاريخ}',ymd(now-2*day))]);
  await s.press(wa(oc,ord));assert.ok(await until(()=>/لا رقم واتساب صالح للورشة/.test(s.text())));assert.equal(s.stored().outbox.length,n0+6,'refused before the queue');
  s.online();assert.ok(await until(()=>!s.stored().outbox.length,15000),'sent');
  const rows=await db.prepare("SELECT kind,ref,workshop_id,supplier_id,phone FROM wa_queue WHERE store_id=? AND kind LIKE 'wo_%' ORDER BY kind,ref").all(A);
  assert.deepEqual(rows.map(y=>[y.kind,y.ref,y.workshop_id,y.supplier_id,y.phone]),[['wo_late',oa,w1,null,'9647701234567'],...[['wo_order',oa,w1,null,'9647701234567'],['wo_order',ob,w1,null,'9647701234567']].sort((p,q)=>p[1]<q[1]?-1:1)]);
  s.w.close();
  s=await screen(seedFor(ac));assert.ok(await until(()=>s.stored()._t_ops&&s.row(oa)));assert.ok(!wa(oa,ord)&&!wa(oa,rem),'the accountant: none');s.w.close();}


 srv.close();console.log('app-workshop OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
