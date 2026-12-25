// M3.5.1 (خطة M3.5): شاشة الأمانات /app/amanat في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: المجموعات الثلاث بعددها
// وترتيبها (متأخرة ثم مستحقة اليوم ثم القادمة) وعدد الأمانات ووزنها، والوسوم والتواريخ، واسم القطعة رابط إلى تفاصيلها في المخزون (?id=)؛
// والنموذج بافتراضيات amForm، والرفض قبل الطابور برسائل الخادم، والزبون المحفوظ (cust_id)، والتوقيع ومسحه، والاستلام دون اتصال (الحمولة
// كما payload والأمانة تظهر فوراً) ثم الإيصال والطباعة، ثم الإرسال إلى الخادم؛ و«تذكير واتساب» للمالك (wa.queue وwa.mark ورابط wa.me بقالب
// المرحلة) وللبائع (في قائمة المالك) وبلا رقم؛ و«تسليم» بتأكيد يذكر الزبون؛ والمحاسب بلا نموذج ولا أزرار؛ وقسم «الأمانات» في الهيكل إليها،
// و«+ أمانة» على الهاتف.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,ResourceLoader}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),AM=require('../web/src/app/amanat.ts');
const {TPL_DEF}=require('../web/src/app/templates.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const ymd=t=>{const d=new Date(t);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
const PNG='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الأمانة',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const now=Date.now(),day=864e5,late=ymd(now-2*day),today=ymd(now),soon=ymd(now+2*day),far=ymd(now+20*day);
 const cu=C.uid(),ids={late:C.uid(),today:C.uid(),soon:C.uid(),far:C.uid()};
 C.enqueue(ns,'customer.set',{id:cu,name:'زينب عبد الله',phone:'07902223141'});
 C.enqueue(ns,'amanah.add',{item_id:ids.late,customer:'حسين كاظم',phone:'07701234567',name:'خاتم رجالي',w:6.1,k:21,reason:'إصلاح',due:late});
 C.enqueue(ns,'amanah.add',{item_id:ids.today,customer:'أم علي',phone:'',name:'سوار',w:18.2,k:21,reason:'فحص',due:today});
 C.enqueue(ns,'amanah.add',{item_id:ids.soon,cust_id:cu,customer:'زينب عبد الله',phone:'',name:'قلادة',w:24,k:21,reason:'ضمان',due:soon});
 C.enqueue(ns,'amanah.add',{item_id:ids.far,customer:'مصطفى جاسم',phone:'07719094400',name:'حلق',w:5.2,k:18,reason:'أخرى',due:far});
 assert.equal((await C.pushAll(ns,napi)).applied,5);
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(seed,at='/app/amanat',wide=true)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=false;w.__prints=0;w.print=()=>{w.__prints++};w.open=(u)=>{w.__opened=u};w.confirm=(m)=>{w.__asked=m;return w.__yes!==false};
   // jsdom بلا رسم: لوحة توقيع تعيد صورة PNG صغيرة
   w.HTMLCanvasElement.prototype.getContext=function(){return {fillRect(){},beginPath(){},moveTo(){},lineTo(){},stroke(){}}};
   w.HTMLCanvasElement.prototype.toDataURL=function(){return PNG};
   w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const groups=()=>[...d.querySelectorAll('section[aria-label="قائمة الأمانات"] h3')].map(h=>[h.textContent,[...h.nextElementSibling.querySelectorAll('li')].map(l=>l.dataset.am)]);
  const row=id=>$(`li[data-am="${id}"]`);
  return {w,d,$,set,click,press,btn,stored,groups,row,text:()=>$('main').textContent}};

 // 1) المالك: المجموعات الثلاث وترتيبها، والعدد والوزن، والوسوم والتواريخ
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.groups().length===3),'read');
 assert.equal(s.$('h1').textContent,'الأمانات');
 assert.deepEqual(s.groups(),[['متأخرة · 1',[ids.late]],['مستحقة اليوم · 1',[ids.today]],['قادمة · 2',[ids.soon,ids.far]]],'late, today, then the upcoming ones by due date');
 assert.ok(s.text().includes('4 أمانة لدى المتجر · 53.5 غ · لا تدخل في قيمة الخزينة ولا تُباع'),s.text());
 const lr=s.row(ids.late).textContent;assert.ok(lr.includes('حسين كاظم')&&lr.includes('07701234567')&&lr.includes('خاتم رجالي 6.1 غ · عيار 21 · إصلاح · كان مستحقاً '+AM.arDate(late))&&lr.includes('متأخرة يومين'),lr);
 assert.ok(s.row(ids.today).textContent.includes('سوار 18.2 غ · عيار 21 · فحص')&&s.row(ids.today).textContent.includes('اليوم')&&!s.row(ids.today).textContent.includes(AM.arDate(today)),'today: the tag, no date');
 assert.ok(s.row(ids.far).textContent.endsWith('حلق 5.2 غ · عيار 18 · أخرى · '+AM.arDate(far)+'تذكير واتساب'+'تسليم'),s.row(ids.far).textContent);
 assert.ok(!/متأخرة|اليوم/.test(s.row(ids.far).textContent),'no tag on an upcoming one');
 const wide=id=>[...s.row(id).children].find(c=>c.tagName==='SPAN');assert.deepEqual([wide(ids.late).textContent,wide(ids.today).textContent,wide(ids.far)],['متأخرة يومين','اليوم',undefined],'the tag beside the buttons on the computer');
 const tone=id=>s.btn('تسليم',s.row(id)).className.includes('bg-gold');
 assert.deepEqual([tone(ids.late),tone(ids.today),tone(ids.soon)],[true,true,false],'the hand-back is gold when it is due');
 // اسم القطعة رابط إلى تفاصيلها في المخزون
 const link=s.row(ids.late).querySelector('a');assert.equal(link.getAttribute('href'),'/app/inventory?id='+ids.late);
 s.click(link);assert.ok(await until(()=>s.w.location.pathname==='/app/inventory'&&s.$('[role=dialog]')&&/خاتم رجالي/.test(s.$('[role=dialog]').textContent)&&/أمانة/.test(s.$('[role=dialog]').textContent)),'the piece opens in the inventory');s.w.close();

 // 2) الهيكل: «الأمانات» إليها، والشارة، و«+ أمانة» على الهاتف
 s=await screen(seedFor(r),'/app/');assert.ok(await until(()=>s.stored().readSid===A));
 const nav=[...s.d.querySelectorAll('nav a')].filter(a=>/^الأمانات/.test(a.textContent));
 assert.equal(nav.length,2,'the side and the bottom bar');assert.ok(nav.every(a=>a.getAttribute('href')==='/app/amanat'),nav.map(a=>a.getAttribute('href')).join());
 assert.ok(nav.every(a=>/2 مستحقة/.test(a.innerHTML)),'the badge stays');
 s.click(nav[0]);assert.ok(await until(()=>s.w.location.pathname==='/app/amanat'&&s.$('h1').textContent==='الأمانات'));
 assert.ok(await until(()=>[...s.d.querySelectorAll('nav a')].filter(a=>/^الأمانات/.test(a.textContent)).every(a=>a.getAttribute('aria-current')==='page')),'the section is current');
 const plus=s.btn('+ أمانة'),form=s.$('#am_f');assert.ok(/\bmd:hidden\b/.test(plus.className),'the phone button');
 assert.ok(/(^| )hidden( |$)/.test(form.className)&&/md:flex/.test(form.className)&&plus.getAttribute('aria-expanded')==='false','the form folds on the phone, shown on the computer');
 s.click(plus);assert.ok(await until(()=>!/(^| )hidden( |$)/.test(s.$('#am_f').className)&&s.btn('+ أمانة').getAttribute('aria-expanded')==='true'),'«+ أمانة» opens it');s.w.close();

 // 3) النموذج: الافتراضيات، والرفض قبل الطابور، والزبون المحفوظ، والتوقيع، والاستلام دون اتصال، والإيصال
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.groups().length===3));s.w.__off=true;
 assert.deepEqual(['#am_cu','#am_c','#am_p','#am_n','#am_w','#am_k','#am_r','#am_d'].map(q=>s.$(q).value),['','','','خاتم','','21','فحص',ymd(Date.now()+7*day)],'as amForm');
 assert.deepEqual([...s.$('#am_r').options].map(o=>o.value),['فحص','إصلاح','ضمان','أخرى'],'the four reasons of the server');
 assert.deepEqual([...s.$('#am_k').options].map(o=>o.value),['9','14','18','21','22','24']);
 assert.deepEqual([...s.$('#am_cu').options].map(o=>o.textContent),['— اكتب يدوياً —','زينب عبد الله']);
 const n0=s.stored().outbox.length,save=()=>s.press(s.btn('حفظ الأمانة وطباعة الوصل'));
 const rejects=async(msg)=>{await save();assert.ok(await until(()=>s.$('#am_err')&&s.$('#am_err').textContent===msg),msg+' / '+(s.$('#am_err')||{}).textContent);assert.equal(s.stored().outbox.length,n0,'nothing queued: '+msg)};
 await rejects('أكمل اسم الزبون والوزن وتاريخ الاستحقاق');
 s.set('#am_c','علي حسن');assert.ok(await until(()=>!s.$('#am_err')),'typing clears the message');s.set('#am_w','100000.1');await rejects('الوزن غير صالح');
 s.set('#am_w','0');await rejects('أكمل اسم الزبون والوزن وتاريخ الاستحقاق');s.set('#am_w','7.85');
 s.set('#am_c','ع'.repeat(81));await rejects('اسم الزبون مطلوب');
 // الزبون المحفوظ يملأ الاسم والهاتف ويُربط، و«اكتب يدوياً» يرفع الربط
 s.set('#am_cu',cu);assert.ok(await until(()=>s.$('#am_c').value==='زينب عبد الله'&&s.$('#am_p').value==='07902223141'));
 s.set('#am_cu','');await wait(80);assert.equal(s.$('#am_c').value,'زينب عبد الله','the typed name stays');s.set('#am_cu',cu);
 s.set('#am_n','  محبس مطلي  ');s.set('#am_k','18');s.set('#am_r','إصلاح');s.set('#am_d',soon);
 // التوقيع ومسحه
 const pt=(t,x)=>s.$('#am_sg').dispatchEvent(new s.w.MouseEvent(t,{bubbles:true,clientX:x,clientY:20}));
 pt('pointerdown',10);pt('pointermove',60);pt('pointerup',60);await wait(80);
 await s.press(s.btn('مسح التوقيع'));await wait(80);
 const cv0=s.$('#am_sg');await save();assert.ok(await until(()=>s.$('#ar_t')),'the receipt');
 let op=s.stored().outbox.at(-1);assert.equal(op.type,'amanah.add');assert.equal(s.stored().outbox.length,n0+1);
 assert.deepEqual(op.payload,{item_id:op.payload.item_id,cust_id:cu,customer:'زينب عبد الله',phone:'07902223141',name:'محبس مطلي',w:7.85,k:18,reason:'إصلاح',due:soon},'as payload: no signature after clearing it');
 assert.equal(s.stored().auL[0].det,'زينب عبد الله · 7.85غ عيار 18 · إصلاح · استحقاق '+soon,'the audit line, as amAdd');
 const rc=s.$('section[aria-labelledby="ar_t"]');assert.ok(rc.classList.contains('print-area'));
 for(const x of ['مجوهرات الأمانة','إيصال أمانة','زينب عبد الله 07902223141','محبس مطلي 7.85غ · عيار 18','إصلاح',soon,'توقيع الزبون: ______________'])assert.ok(rc.textContent.includes(x),x);
 assert.equal(s.w.__prints,1,'printed once');await s.press(s.btn('طباعة نسخة للزبون'));assert.equal(s.w.__prints,2);
 await s.press(s.btn('إغلاق'));assert.ok(await until(()=>s.groups().length===3));assert.ok(s.$('#am_sg')&&s.$('#am_sg')!==cv0,'a fresh signature pad');
 const mine=op.payload.item_id;assert.deepEqual(s.groups()[2],['قادمة · 3',[ids.soon,mine,ids.far]],'shown at once, in its place');
 assert.ok(s.text().includes('5 أمانة لدى المتجر · 61.35 غ'));assert.deepEqual(['#am_cu','#am_c','#am_n','#am_w'].map(q=>s.$(q).value),['','','خاتم',''],'a fresh form');
 assert.ok(s.stored().items.some(i=>i.id===mine&&i.status==='أمانة'&&i.barcode==='AM'+mine.slice(-6)),'its piece, as amAdd');
 // بالتوقيع: في الحمولة وفي الإيصال
 s.set('#am_c','نور الهدى سالم');s.set('#am_w','5.2');pt('pointerdown',10);pt('pointerup',40);await wait(80);await save();assert.ok(await until(()=>s.$('#ar_t')));
 op=s.stored().outbox.at(-1);assert.equal(op.payload.signature,PNG);assert.equal(s.$('section[aria-labelledby="ar_t"] img').getAttribute('src'),PNG);
 await s.press(s.btn('إغلاق'));const signed=op.payload.item_id;
 // ثم الإرسال: تبقى بعد القراءة، والخادم يحفظها
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));
 assert.ok(await until(()=>!s.stored().outbox.some(o=>o.type==='amanah.add')&&s.groups()[2][1].length===4,12000),'sent and read back');
 const sv=(await call('GET','/state',null,r.token)).amanat;assert.ok(sv.some(a=>a.item_id===mine&&a.cust_id===cu)&&sv.some(a=>a.item_id===signed&&a.has_sig),JSON.stringify(sv));

 // 4) «تذكير واتساب»: المالك يفتح واتساب بقالب المرحلة، وبلا رقم رسالة
 s.w.__off=true;await s.press(s.btn('تذكير واتساب',s.row(ids.late)));
 assert.ok(await until(()=>s.stored().outbox.at(-1).type==='wa.mark'));let ob=s.stored().outbox,wq=ob.at(-2);
 assert.equal(wq.type,'wa.queue');const lateText=TPL_DEF.amanat_late.replace('{الاسم}','حسين كاظم').replace('{المتجر}','مجوهرات الأمانة').replace('{القطعة}','خاتم رجالي').replace('{التاريخ}',late);
 assert.deepEqual({...wq.payload,id:0},{id:0,phone:'9647701234567',text:lateText,kind:'amanat_late',ref:'am:'+ids.late+':amanat_late'},'as amWa');
 assert.equal(s.w.__opened,'https://wa.me/9647701234567?text='+encodeURIComponent(lateText));assert.ok(/فُتح واتساب والرسالة جاهزة/.test(s.text()));
 s.w.__opened=undefined;const before=s.stored().outbox.length;await s.press(s.btn('تذكير واتساب',s.row(ids.today)));
 assert.ok(await until(()=>/لا يوجد رقم واتساب لهذا الزبون — أضفه أولاً/.test(s.text())));assert.equal(s.stored().outbox.length,before);assert.equal(s.w.__opened,undefined);
 // الزبون المحفوظ: رقمه من بطاقته، وقبل الاستحقاق بيومين
 await s.press(s.btn('تذكير واتساب',s.row(ids.soon)));assert.ok(await until(()=>s.stored().outbox.at(-2).type==='wa.queue'&&s.stored().outbox.at(-2).payload.kind==='amanat_before'));
 wq=s.stored().outbox.at(-2);assert.equal(wq.payload.cust_id,cu);assert.equal(wq.payload.phone,'9647902223141');assert.ok(wq.payload.text.includes('(قلادة)')&&wq.payload.text.includes(soon));

 // 5) «تسليم»: بتأكيد يذكر الزبون، والرفض لا يغيّر شيئاً
 s.w.__yes=false;const b2=s.stored().outbox.length;await s.press(s.btn('تسليم',s.row(ids.far)));await wait(100);
 assert.equal(s.w.__asked,'تأكيد تسليم الأمانة للزبون مصطفى جاسم؟');assert.equal(s.stored().outbox.length,b2);assert.ok(s.row(ids.far));
 s.w.__yes=true;await s.press(s.btn('تسليم',s.row(ids.far)));assert.ok(await until(()=>!s.row(ids.far)),'gone at once');
 op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload,s.stored().auL[0].det],['amanah.return',{item_id:ids.far},'مصطفى جاسم']);
 assert.ok(/سُلِّمت أمانة مصطفى جاسم/.test(s.text()));assert.ok(!s.stored().items.some(i=>i.id===ids.far),'its piece too');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>!s.stored().outbox.length,12000));
 assert.ok(!(await call('GET','/state',null,r.token)).amanat.some(a=>a.item_id===ids.far),'returned in the server');s.w.close();

 // 6) البائع: يستلم ويذكّر (في قائمة المالك)، والمحاسب يرى ولا يكتب
 s=await screen(seedFor(se));assert.ok(await until(()=>s.stored().readSid===A&&s.groups().length===3));
 assert.ok(s.$('#am_f')&&s.btn('تسليم',s.row(ids.late)),'the seller writes');s.w.__off=true;
 await s.press(s.btn('تذكير واتساب',s.row(ids.late)));assert.ok(await until(()=>s.stored().outbox.at(-1)?.type==='wa.queue'));
 assert.equal(s.w.__opened,undefined,'the seller does not open WhatsApp');assert.ok(/جُهّزت الرسالة في قائمة المدير/.test(s.text()));s.w.close();
 s=await screen(seedFor(ac));assert.ok(await until(()=>s.stored().readSid===A&&s.groups().length===3),'the accountant sees them');
 assert.equal(s.$('#am_f'),null);assert.equal(s.btn('+ أمانة'),undefined);assert.equal(s.d.querySelectorAll('section[aria-label="قائمة الأمانات"] button').length,0,'no buttons');s.w.close();

 // 7) بلا أمانات، وقبل القراءة الأولى
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A));s.w.__off=true;
 const put=fn=>{const x=s.stored();fn(x);s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))};
 // مجموعة بلا أمانات لا تظهر، والوزن بلا كسور عائمة
 put(x=>{x.items=[...x.items,{id:'f1',name:'أ',w:0.1,k:21,status:'أمانة'},{id:'f2',name:'ب',w:0.2,k:21,status:'أمانة'}];x.am=[{item_id:'f1',customer:'أ',due:far,reason:'فحص'},{item_id:'f2',customer:'ب',due:far,reason:'فحص'}]});
 assert.ok(await until(()=>s.groups().length===1&&s.groups()[0][0]==='قادمة · 2'),'only the upcoming group');assert.ok(s.text().includes('2 أمانة لدى المتجر · 0.3 غ'),s.text());
 put(x=>{x.am=[]});assert.ok(await until(()=>/لا أمانات/.test(s.text())&&s.text().includes('0 أمانة لدى المتجر · 0 غ')));
 // قبل القراءة الأولى: التنبيه، ولا نموذج ولا «+ أمانة» ولا أزرار، والقائمة تبقى (قاعدة الشاشات، مراجعة المنسّق على #248)
 put(x=>{x.readSid='';x.am=[{item_id:'f1',customer:'أ',due:late,reason:'فحص'}]});
 assert.ok(await until(()=>/لم تُقرأ بيانات المتجر على هذا الجهاز بعد/.test(s.text())&&s.row('f1')));
 assert.equal(s.$('#am_f'),null,'no form before the first read');assert.equal(s.btn('+ أمانة'),undefined);assert.equal(s.d.querySelectorAll('section[aria-label="قائمة الأمانات"] button').length,0,'no buttons');
 put(x=>{x.readSid=A});assert.ok(await until(()=>s.$('#am_f')&&s.btn('تسليم',s.row('f1'))),'back after the read');s.w.close();

 // «جرّب الشاشة الجديدة» في أمانات القديمة (M3.5.4)
 {const old=await JSDOM.fromURL(base+'/old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,y)=>fetch(new URL(u,base+'/'),y);w.localStorage.setItem(C.KEY,seedFor(r))}});
 assert.ok(await until(()=>old.window.eval('!!D.auth&&!syncing')));const od=old.window.document;old.window.eval("view='am';render()");
 assert.ok(await until(()=>od.querySelector('#nwm a')),'the link in the old am');
 assert.deepEqual([od.querySelector('#nwm a').getAttribute('href'),od.querySelector('#nwm a').textContent],['/app/amanat','جرّب الشاشة الجديدة']);} // تبقى مفتوحة: مزامنتها الخلفية تكتب في النافذة بعد إغلاقها، والعملية تنتهي بعدها
 srv.close();console.log('app-amanat OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
