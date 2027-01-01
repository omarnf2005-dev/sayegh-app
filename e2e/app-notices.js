// P4-U.2 (docs/migration-plan.md «P4-U: PR plan»): رسائل المنصة في المتجر في jsdom على الخادم الحقيقي من web/dist-e2e/. يثبت: الجرس بعدد
// غير المقروء لكل مستخدم ورابطه القائمة؛ والشريط للتحذير والحرجة غير المغلقة (حتى ثلاث ثم «و{N} أخرى»)، والإغلاق مسجَّل في الخادم ويبقى
// بعد إعادة التحميل، والحرجة غير القابلة للإغلاق بلا زر؛ والقائمة تسجّل قراءة ما ظهر وحده، وتعلّم «جديدة»؛ والنص المحقون يظهر نصاً، والعريض
// وحده؛ وأن الجرس والشريط لا يمنعان المزامنة ولا العمل (شرط المنسّق على #348): الطابور يُرسل والشريط ظاهر، ودون اتصال تبقى الشاشات؛
// وفي القراءة فقط تظهر الرسائل؛ ورسالة متجر آخر لا تظهر.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),M=require('../lib/domain/messages.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e'),DAY=864e5;
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const id=(await call('POST','/auth/register',{store_name:'مجوهرات الإشعارات',name:'أحمد',password:'owner-pass-1'})).store_id;
 const o=await call('POST','/auth/login',{store_id:id,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',password:'seller-pass-1',role:'seller'},o.token);
 const sl=await call('POST','/auth/login',{store_id:id,name:'علي',password:'seller-pass-1'});
 const other=(await call('POST','/auth/register',{store_name:'متجر آخر',name:'سارة',password:'owner-pass-1'})).store_id;
 const t0=Date.now()-60e3;let k=0;
 const pub=(b)=>M.create(db,{title:'عنوان',body:'نص',kind:'info',target:{all:true},starts_at:t0+(k++),publish:true,...b},'admin',t0);
 const info=await pub({title:'إشعار عام',body:'سطر أول\nسطر ثانٍ'});
 const warn=await pub({title:'تنبيه الصيانة',body:'نص',kind:'warning'});
 // الخادم يرفض الوسم عند الكتابة، فيُحقن في القاعدة مباشرة ليُثبت أن الواجهة ترسمه نصاً على أي حال
 db.prepare('UPDATE platform_messages SET body=? WHERE id=?').run('<b>وسم</b> و**مهم** <script>x</script>',warn.id);
 const crit=await pub({title:'رسالة عاجلة',body:'لا تُغلق',kind:'critical',dismissible:false});
 await pub({title:'لمتجر آخر',kind:'warning',target:{stores:[other]}});
 const seedFor=(x,f)=>{const s=mem();C.applyLogin(s,x);if(f)C.update(s,f);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(p,seed,{failMsgs=false}={})=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=false;w.__fail=failMsgs;w.__req=[];w.fetch=(u,o)=>{const s=String(u);w.__req.push(s);if(w.__off)return Promise.reject(new TypeError('offline'));if(w.__fail&&/\/messages/.test(s))return Promise.reject(new TypeError('offline'));return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};
   w.confirm=()=>true;if(seed)w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY)||'null');
  const bell=()=>[...d.querySelectorAll('header a')].find(a=>a.getAttribute('href')==='/app/notices');
  const banner=()=>[...d.querySelectorAll('#nb article')].map(a=>a.getAttribute('data-msg'));
  return {w,d,$,click,stored,bell,banner}};
 const uid=name=>db.prepare('SELECT id FROM users WHERE store_id=? AND name=?').get(id,name).id;
 const srvMsgs=async(name)=>(await M.storeMessages(db,id,uid(name),Date.now())).messages;

 // 1) الجرس والشريط للمالك، والنص المحقون نص
 let s=await screen('/app/',seedFor(o));
 assert.ok(await until(()=>s.bell()&&s.bell().getAttribute('aria-label')==='الإشعارات: 3 غير مقروءة'),'the bell with the unread count: '+(s.bell()&&s.bell().getAttribute('aria-label')));
 assert.ok(await until(()=>s.banner().length===2),'the banner: warning and critical');
 assert.deepEqual(s.banner(),[crit.id,warn.id],'newest first, no info, no other store\'s');
 const wa=s.$('#nb article[data-msg="'+warn.id+'"]');
 assert.ok(wa.textContent.includes('<b>وسم</b>')&&wa.textContent.includes('<script>x</script>'),'markup shows as text');
 assert.equal(wa.querySelector('b'),null);assert.equal(wa.querySelector('script'),null,'no element from the text');
 assert.equal(wa.querySelector('strong').textContent,'مهم','bold alone');
 assert.ok(wa.textContent.includes('تنبيه'),'the kind label');assert.equal(wa.getAttribute('data-kind'),'warning');
 const ca=s.$('#nb article[data-msg="'+crit.id+'"]');
 assert.equal([...ca.querySelectorAll('button')].find(b=>b.textContent==='إغلاق'),undefined,'no close on a message that does not dismiss');
 assert.ok(ca.textContent.includes('عاجل'));
 // الإغلاق في الخادم
 s.click([...wa.querySelectorAll('button')].find(b=>b.textContent==='إغلاق'));
 assert.ok(await until(()=>s.banner().length===1&&s.banner()[0]===crit.id),'closed');
 assert.ok((await srvMsgs('أحمد')).find(m=>m.id===warn.id).dismissed,'recorded in the server');
 assert.ok(await until(()=>s.bell().getAttribute('aria-label')==='الإشعارات: 2 غير مقروءة'),'and counts as read');
 s.w.close();
 // بعد إعادة التحميل يبقى مغلقاً، وعلى جهاز آخر
 s=await screen('/app/inventory',seedFor(o));
 assert.ok(await until(()=>s.banner().length===1&&s.banner()[0]===crit.id),'still closed after a reload');
 s.w.close();

 // 2) القائمة تسجّل قراءة ما ظهر، وتعلّم «جديدة»
 s=await screen('/app/notices',seedFor(o));
 assert.ok(await until(()=>s.$('#nt_list')&&s.$('#nt_list').querySelectorAll('article').length===3),'the list: the store\'s three');
 assert.equal(s.d.querySelector('main h1').textContent,'إشعارات المنصة');
 assert.equal(s.d.querySelector('main h1').nextElementSibling.textContent,'رسائل إدارة المنصة إلى متجرك. ويمكنك إغلاق التنبيهات منها هنا أو من اللافتة.');
 const tag=a=>[...a.querySelectorAll('span')].some(x=>x.textContent==='جديدة');
 const art=id=>s.$('#nt_list article[data-msg="'+id+'"]');
 assert.ok(await until(()=>tag(art(crit.id))&&tag(art(info.id))),'new on the two unread');
 assert.ok(!tag(art(warn.id)),'not on the one read');
 const arts=[art(crit.id),art(info.id),art(warn.id)];
 assert.ok(arts[2].textContent.includes('مغلقة'),'the closed one says so');
 assert.ok(arts[1].querySelector('br'),'line breaks');
 assert.ok(await until(async()=>(await srvMsgs('أحمد')).every(m=>m.read)),'read in the server once shown');
 assert.ok(await until(()=>s.bell().getAttribute('aria-label')==='الإشعارات'),'the bell without a count');
 assert.deepEqual([...s.$('#nt_list').querySelectorAll('article')].map(a=>a.getAttribute('data-msg')),[crit.id,info.id,warn.id],'the order as opened: new first, then the read one, without jumping');
 s.w.close();

 // 3) لكل مستخدم: البائع بعدده
 s=await screen('/app/',seedFor(sl));
 assert.ok(await until(()=>s.bell()&&s.bell().getAttribute('aria-label')==='الإشعارات: 3 غير مقروءة'),'the seller\'s own count');
 assert.ok(await until(()=>s.banner().length===2),'the seller\'s banner still has the warning');
 s.w.close();

 // 4) لا يمنع المزامنة ولا العمل: عملية في الطابور تُرسل والشريط ظاهر، ودون اتصال تبقى الشاشة
 const queued={op_id:C.uid(),type:'attempt.log',payload:{kind:'x',detail:'y'},t:Date.now(),sid:id,st:'pending',tries:0};
 s=await screen('/app/',seedFor(sl,x=>{x.outbox.push(queued)}));
 assert.ok(await until(()=>s.banner().length===2&&s.stored().outbox.length===0),'the queue is sent with the banner up');
 s.w.__off=true;s.w.dispatchEvent(new s.w.Event('offline'));
 assert.ok(await until(()=>/دون اتصال/.test(s.$('header').textContent)),'offline');
 assert.equal(s.banner().length,2,'the banner stays with what was read');
 assert.ok(C.enqueue({getItem:k=>s.w.localStorage.getItem(k),setItem:(k,v)=>s.w.localStorage.setItem(k,v)},'attempt.log',{kind:'x',detail:'y'}).op_id,'work goes on');
 s.w.close();
 // القائمة بلا اتصال قبل أي قراءة
 s=await screen('/app/notices',seedFor(o),{failMsgs:true});
 assert.ok(await until(()=>/لا اتصال بالخادم: الإشعارات تحتاج الاتصال/.test(s.d.querySelector('main').textContent)),'the list says it needs the server');
 assert.ok(!s.$('#nb'),'no banner');s.w.close();

 // 5) أكثر من ثلاث في الشريط، ولا إشعارات
 for(let i=0;i<3;i++)await pub({title:'تحذير '+i,kind:'warning'});
 s=await screen('/app/',seedFor(o));
 assert.ok(await until(()=>s.banner().length===3),'three at most');
 const more=[...s.$('#nb').querySelectorAll('a')].find(a=>a.textContent==='و1 أخرى');
 assert.ok(more&&more.getAttribute('href')==='/app/notices','and one more, to the list');
 s.w.close();
 const id2=(await call('POST','/auth/register',{store_name:'مجوهرات بلا رسائل',name:'منى',password:'owner-pass-1'})).store_id;
 db.prepare("UPDATE platform_messages SET status='cancelled'").run();
 const o2=await call('POST','/auth/login',{store_id:id2,name:'منى',password:'owner-pass-1'});
 s=await screen('/app/notices',seedFor(o2));
 assert.ok(await until(()=>s.$('#nt_empty')&&s.$('#nt_empty').textContent==='لا إشعارات الآن.'),'nothing now');
 assert.ok(s.bell()&&s.bell().getAttribute('aria-label')==='الإشعارات');assert.equal(s.$('#nb'),null);
 s.w.close();

 // 6) في القراءة فقط تظهر الرسائل، وبطاقة «الإدارة» لكل الأدوار
 const late=await pub({title:'بعد القراءة فقط',kind:'critical'});
 db.prepare('UPDATE subscriptions SET trial_ends_at=? WHERE store_id=?').run(Date.now()-DAY,id2);
 s=await screen('/app/',seedFor(o2));
 assert.ok(await until(()=>s.banner().includes(late.id)),'read-only: still shown');s.w.close();
 s=await screen('/app/settings',seedFor(sl));
 const card=[...s.d.querySelectorAll('main a')].find(a=>a.getAttribute('href')==='/app/notices');
 assert.ok(await until(()=>card||[...s.d.querySelectorAll('main a')].find(a=>a.getAttribute('href')==='/app/notices')),'the card for the seller too');
 s.w.close();
 srv.close();console.log('app-notices OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
