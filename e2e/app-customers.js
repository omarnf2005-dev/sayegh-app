// M3.9.0 (خطة M3.9، القرار 2): شاشة الزبائن /app/customers في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: القائمة
// بالعدد ومن بلا رقم والبحث بالاسم والرقم، وسطر آخر زيارة وعدد الفواتير من /customers/stats (في cst المشترك)، والمعطّل لا يُعرض، وملف
// الزبون (الإنفاق والفواتير وآخر زيارة والتفضيل، والمشتريات من /customers/profile، والأمانة من am المشترك، والملاحظات)، والهوية مخفية
// بوسم «هوية محفوظة» وحده، ودون اتصال «المشتريات تحتاج اتصالاً»، والتعديل والإضافة بحمولة cuSave والرفض قبل الطابور برسالة الخادم،
// وصورة الهوية مصغّرة إلى 900 بكسل JPEG، وواتساب للمالك (wa.queue وwa.mark ورابط wa.me) وللبائع (للمدير)، وبلا رقم، و«بيع للزبون»
// إلى البيع بالزبون مختاراً، و«رابط البوابة» للمالك وحده، وقسم «الزبائن» في الهيكل، والمحاسب بلا شاشة ولا قراءة، ولا كتابة قبل القراءة.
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الزبائن',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سلمى',role:'accountant',password:'acct-pass-123'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سلمى',password:'acct-pass-123'});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(fn)C.update(s,fn);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name,cu1=C.uid(),cu2=C.uid(),gone=C.uid(),it=C.uid(),itB=C.uid(),am=C.uid();
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});
 C.enqueue(ns,'customer.set',{id:cu1,name:'زينب عبد الله',phone:'07902223141',id_no:'ID-5501',notes:'تحب التصاميم الخفيفة'});
 C.enqueue(ns,'customer.set',{id:cu2,name:'حسين كاظم',phone:''});
 C.enqueue(ns,'customer.set',{id:gone,name:'زبون معطّل',phone:''});C.enqueue(ns,'customer.set',{id:gone,name:'زبون معطّل',phone:'',active:false});
 C.enqueue(ns,'item.add',{item:{id:it,name:'قلادة',w:10,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(ns,'item.add',{item:{id:itB,name:'حلق',w:6,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(ns,'amanah.add',{item_id:am,cust_id:cu1,customer:'زينب عبد الله',phone:'07902223141',name:'سوار',w:24,k:21,reason:'إصلاح',due:'2027-01-05'});
 assert.equal((await C.pushAll(ns,napi)).applied,8);await C.pullState(ns,napi);
 const sp=S.salePayload(C.load(ns),{...S.emptyCart(),ids:[it],ok:true,cu:cu1,cn:'زينب عبد الله',ci:'ID-5501'});C.enqueue(ns,'sale',sp);assert.equal((await C.pushAll(ns,napi)).applied,1);
 const inv=(await call('GET','/invoices',null,r.token)).rows.find(v=>v.cust_id===cu1);assert.ok(inv&&inv.no,'a numbered sale for the customer');
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,url='/app/customers',off=false)=>{
  const html=(await (await fetch(base+url)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+url,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__req=[];w.__clip=[];w.__canvas=[];w.open=(u)=>{w.__opened=u};
   w.fetch=(u,o)=>{w.__req.push(String(u));return w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};
   Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async t=>{w.__clip.push(t)}},configurable:true});
   // صورة الهوية: لا canvas في jsdom، فصورة 1800×1200 ولوحة تسجّل مقاسها
   w.Image=class{set src(v){this.width=1800;this.height=1200;setTimeout(()=>this.onload&&this.onload())}};
   w.HTMLCanvasElement.prototype.getContext=function(){return {drawImage:()=>{}}};
   w.HTMLCanvasElement.prototype.toDataURL=function(type,q){w.__canvas.push([this.width,this.height,type,q]);return 'data:image/jpeg;base64,'+'A'.repeat(2000)};
   w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:el.tagName==='TEXTAREA'?w.HTMLTextAreaElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d)=>[...root.querySelectorAll('main button, [role=dialog] button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const list=()=>$('section[aria-label="قائمة الزبائن"]');
  return {w,d,$,set,click,press,btn,stored,list,text:()=>$('main').textContent,row:id=>$(`[data-cu="${id}"]`)}};

 // 1) المالك: القائمة والعدد والإحصاءات
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.stored().cst&&s.stored().cst.stats[cu1]),'stats read into cst');
 assert.ok(s.w.__req.some(u=>u.endsWith('/customers/stats')),'GET /customers/stats');assert.ok(typeof s.stored()._t_cst==='number'&&s.stored()._e_cst==='','as ensure');
 assert.equal(s.d.querySelector('nav[aria-label=الأقسام] [aria-current=page]').textContent,'الزبائن','the customers section');
 assert.ok(await until(()=>/زبونان · 1 بلا رقم واتساب/.test(s.list().textContent)),'the count: '+s.list().textContent);
 assert.equal(s.row(gone),null,'an inactive customer is not listed');
 assert.ok(await until(()=>/آخر زيارة اليوم · فاتورة واحدة/.test(s.row(cu1).textContent)),'last visit and invoices: '+s.row(cu1).textContent);
 assert.ok(/لا مشتريات مسجَّلة · بلا رقم واتساب/.test(s.row(cu2).textContent));
 assert.ok(!s.text().includes('ID-5501'),'the identity number is not shown in the list');
 s.set('#cu_q','زينب');assert.ok(await until(()=>s.row(cu2)===null&&s.row(cu1)),'search by name');
 s.set('#cu_q','790222');assert.ok(await until(()=>s.row(cu2)===null&&s.row(cu1)),'search by number');
 s.set('#cu_q','لا أحد');assert.ok(await until(()=>/لا زبون يطابق البحث/.test(s.list().textContent)));s.set('#cu_q','');
 // 2) ملف الزبون: بيع ثانٍ بعد قراءة الإحصاءات، فالملف من /customers/profile أحدث من القائمة
 await C.pullState(ns,napi);C.enqueue(ns,'sale',S.salePayload(C.load(ns),{...S.emptyCart(),ids:[itB],ok:true,cu:cu1,cn:'زينب عبد الله',ci:'ID-5501'}));assert.equal((await C.pushAll(ns,napi)).applied,1);
 const inv2=(await call('GET','/invoices',null,r.token)).rows.find(v=>v.cust_id===cu1&&v.no!==inv.no);assert.ok(inv2&&inv2.no);
 await s.press(s.row(cu1));assert.ok(await until(()=>s.$('#cp_n')&&s.$('#cp_n').textContent==='زينب عبد الله'));
 assert.equal(s.row(cu1).getAttribute('aria-current'),'true');assert.ok(s.list().className.split(' ').includes('hidden'),'on the phone the profile replaces the list');
 const pf=()=>s.$('#cu_profile').textContent;
 assert.ok(/\+9647902223141/.test(pf())&&/هوية محفوظة/.test(pf()),'the number and the identity tag: '+pf());assert.ok(!s.text().includes('ID-5501'),'the identity number is hidden in the profile');
 assert.ok(await until(()=>s.$('table[aria-label="مشتريات الزبون"]')),'the purchases');
 assert.ok(pf().includes('إجمالي الإنفاق'+(inv.total+inv2.total).toLocaleString('en-US')+' د.ع'),'spent, from the profile: '+pf());assert.ok(/الفواتير2متوسط الوزن 8 غ/.test(pf())&&/آخر زيارةاليوم/.test(pf())&&pf().includes('تفضّلعيار 21 · '+T));
 assert.ok(/فاتورة واحدة/.test(s.row(cu1).textContent),'the list keeps its last read of the stats');
 const trs=[...s.d.querySelectorAll('table[aria-label="مشتريات الزبون"] tbody tr')].map(x=>x.textContent);assert.equal(trs.length,2);assert.ok(trs[0].includes(inv2.no)&&trs[0].includes('حلق · 6 غ'),'newest first');const tr=trs[1];
 assert.ok(tr.includes(inv.no)&&tr.includes('قلادة · 10 غ')&&tr.includes(inv.total.toLocaleString('en-US')+' د.ع'),'the invoice line: '+tr);
 assert.ok(/أمانة لدى المتجرسوار 24 غ · إصلاح · تُسلَّم 2027-01-05/.test(pf()),'the consignment from am');assert.ok(/ملاحظاتتحب التصاميم الخفيفة/.test(pf()));
 // دون اتصال: المشتريات تحتاج اتصالاً، والإحصاءات من آخر قراءة
 s.w.__off=true;await s.press(s.btn('→ الزبائن'));assert.ok(await until(()=>!s.list().className.split(' ').includes('hidden')),'back to the list');
 await s.press(s.row(cu2));assert.ok(await until(()=>/المشتريات تحتاج اتصالاً بالخادم/.test(s.text())),'offline');assert.ok(/الفواتير0/.test(pf())&&!/هوية محفوظة/.test(pf())&&/أمانة لدى المتجرلا أمانات/.test(pf()),'another customer: no identity tag, no consignment');
 // 3) التعديل: الهوية مطويّة، والرفض قبل الطابور، والحمولة كما cuSave
 await s.press(s.row(cu1));assert.ok(await until(()=>s.$('#cp_n')));await s.press(s.btn('تعديل'));assert.ok(await until(()=>s.$('#cu_n')));
 assert.equal(s.$('#cu_n').value,'زينب عبد الله');assert.equal(s.$('#cu_i'),null,'the identity is folded');assert.ok(/الهوية \(اختياري\) · محفوظة/.test(s.text()));
 await s.press([...s.d.querySelectorAll('main button')].find(b=>/الهوية \(اختياري\)/.test(b.textContent)));assert.ok(await until(()=>s.$('#cu_i')));assert.equal(s.$('#cu_i').value,'ID-5501');
 const q0=s.stored().outbox.length;s.set('#cu_p','123');await s.press(s.btn('حفظ'));assert.ok(await until(()=>/رقم واتساب غير صالح \(8 إلى 15 رقماً مع مفتاح الدولة\)/.test(s.text())));
 s.set('#cu_p','0790 222 3141');s.set('#cu_n','');await s.press(s.btn('حفظ'));assert.ok(await until(()=>s.$('#cu_err')&&s.$('#cu_err').textContent==='اسم الزبون مطلوب'));assert.equal(s.stored().outbox.length,q0,'nothing queued');
 s.set('#cu_n',' زينب عبد الله ');s.set('#cu_o','مقاس الخاتم 14');assert.ok(/يُحفظ هكذا: 9647902223141/.test(s.text()));await s.press(s.btn('حفظ'));
 assert.ok(await until(()=>/حُفظ الزبون زينب عبد الله/.test(s.text())&&s.$('#cp_n')),'saved, back to the profile');
 let op=s.stored().outbox.at(-1);assert.deepEqual([op.type,op.payload],['customer.set',{id:cu1,name:'زينب عبد الله',phone:'9647902223141',id_no:'ID-5501',notes:'مقاس الخاتم 14'}],'as cuSave');
 const loc=s.stored().cu.find(c=>c.id===cu1);assert.deepEqual([loc.notes,loc.has_img,typeof loc.token],['مقاس الخاتم 14',false,'string'],'the local row keeps the portal token');
 // 4) زبون جديد بصورة هوية مصغّرة
 await s.press(s.btn('+ زبون'));assert.ok(await until(()=>s.$('#cu_ft')&&s.$('#cu_ft').textContent==='زبون جديد'));s.set('#cu_n','مصطفى جاسم');s.set('#cu_p','07905554433');
 await s.press([...s.d.querySelectorAll('main button')].find(b=>/الهوية \(اختياري\)/.test(b.textContent)));assert.ok(await until(()=>s.$('#cu_f')));
 const file=new s.w.File(['x'],'id.png',{type:'image/png'});Object.defineProperty(s.$('#cu_f'),'files',{value:[file]});s.$('#cu_f').dispatchEvent(new s.w.Event('change',{bubbles:true}));
 assert.ok(await until(()=>/جاهزة للحفظ ✓/.test(s.text())),'shrunk');assert.deepEqual(s.w.__canvas.at(-1),[900,600,'image/jpeg',0.6],'900 px on the long side, JPEG at 0.6, as cuImg');
 s.set('#cu_i','  B-77 ');await s.press(s.btn('حفظ'));assert.ok(await until(()=>/حُفظ الزبون مصطفى جاسم/.test(s.text())));
 op=s.stored().outbox.at(-1);const nid=op.payload.id;assert.deepEqual(op.payload,{id:nid,name:'مصطفى جاسم',phone:'9647905554433',id_no:'B-77',notes:'',id_image:'data:image/jpeg;base64,'+'A'.repeat(2000)});
 assert.equal(s.stored().cu[0].id,nid,'first in the list, as cuSave');assert.equal(s.$('#cp_n').textContent,'مصطفى جاسم','its profile');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'sent');
 const sc=(await call('GET','/state',null,r.token)).customers;assert.deepEqual([sc.find(c=>c.id===nid).has_img,sc.find(c=>c.id===nid).id_no,sc.find(c=>c.id===cu1).notes],[true,'B-77','مقاس الخاتم 14'],'on the server');
 // 5) واتساب للمالك
 await s.press(s.row(cu1));assert.ok(await until(()=>s.$('#cp_n')&&s.$('#cp_n').textContent==='زينب عبد الله'));await s.press(s.btn('مراسلة واتساب'));assert.ok(await until(()=>s.$('#wa_k')));
 assert.deepEqual([...s.$('#wa_k').options].map(o=>o.value),['thanks','offer','custom','amanat_before','amanat_due','amanat_late'],'the amanat reminders for a customer with a consignment');
 assert.ok(/إلى: 9647902223141/.test(s.$('[role=dialog]').textContent));assert.ok(s.$('#wa_x').value.includes('مجوهرات الزبائن')&&s.$('#wa_x').value.includes('زينب عبد الله'));
 s.set('#wa_k','amanat_due');assert.ok(await until(()=>s.$('#wa_x').value.includes('(سوار)')&&s.$('#wa_x').value.includes('2027-01-05')),'the item and due date, as waPrev');
 s.set('#wa_x','');await s.press(s.btn('فتح واتساب'));assert.ok(await until(()=>/اكتب نص الرسالة/.test(s.$('[role=dialog]').textContent)));
 s.set('#wa_x','موعدكم غداً');s.w.__off=true;const q1=s.stored().outbox.length;await s.press(s.btn('فتح واتساب'));assert.ok(await until(()=>s.stored().outbox.length===q1+2&&!s.$('[role=dialog]')));
 const [wq,wm]=s.stored().outbox.slice(-2);assert.deepEqual([wq.type,wq.payload.cust_id,wq.payload.phone,wq.payload.kind,wq.payload.text,wm.type,wm.payload],['wa.queue',cu1,'9647902223141','amanat_due','موعدكم غداً','wa.mark',{id:wq.payload.id,status:'opened'}]);
 assert.equal(s.w.__opened,'https://wa.me/9647902223141?text='+encodeURIComponent('موعدكم غداً'));assert.ok(/فُتح واتساب والرسالة جاهزة/.test(s.text()));
 // Escape يغلق النافذة
 await s.press(s.btn('مراسلة واتساب'));assert.ok(await until(()=>s.$('#wa_k')));s.d.dispatchEvent(new s.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.ok(await until(()=>!s.$('[role=dialog]')),'Escape closes');
 // بلا رقم
 await s.press(s.btn('→ الزبائن'));await s.press(s.row(cu2));assert.ok(await until(()=>s.$('#cp_n')&&s.$('#cp_n').textContent==='حسين كاظم'));
 assert.deepEqual([...((await s.press(s.btn('مراسلة واتساب')),await until(()=>s.$('#wa_k')),s.$('#wa_k')).options)].map(o=>o.value),['thanks','offer','custom'],'no amanat reminders without a consignment');
 assert.ok(/لا يوجد رقم واتساب لهذا الزبون/.test(s.$('[role=dialog]').textContent));const q2=s.stored().outbox.length;await s.press(s.btn('فتح واتساب'));
 assert.ok(await until(()=>/أضفه من تبويب الزبائن/.test(s.$('[role=dialog]').textContent)));assert.equal(s.stored().outbox.length,q2,'nothing queued');await s.press(s.btn('إغلاق'));
 // رابط البوابة للمالك
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0));const tok=s.stored().cu.find(c=>c.id===cu1).token;
 await s.press(s.btn('→ الزبائن'));await s.press(s.row(cu1));assert.ok(await until(()=>s.btn('رابط البوابة')));await s.press(s.btn('رابط البوابة'));
 assert.ok(await until(()=>s.w.__clip.length===1));assert.equal(s.w.__clip[0],base+'/c/'+tok);assert.ok(await until(()=>/نُسخ رابط بوابة زينب عبد الله/.test(s.text())));
 // «بيع للزبون»: البيع بالزبون مختاراً واسمه وهويته
 await s.press(s.btn('بيع للزبون'));assert.ok(await until(()=>s.w.location.pathname==='/app/sale'&&s.$('#sl_for')),'to the sale');assert.equal(s.$('#sl_for').textContent,'البيع للزبون: زينب عبد الله','said on the empty cart');
 const it2=C.uid();C.enqueue(ns,'item.add',{item:{id:it2,name:'خاتم',w:4,k:21,origin:T,stamped:true,status:'جديد',note:''}});await C.pushAll(ns,napi);s.w.dispatchEvent(new s.w.Event('online'));
 assert.ok(await until(()=>s.$(`li[data-id="${it2}"] button`)),'the new item offered');await s.press(s.$(`li[data-id="${it2}"] button`));
 assert.ok(await until(()=>s.$('#sl_cu')&&s.$('#sl_cu').value===cu1),'the customer chosen, as pcuSet');s.w.close();
 // 6) البائع: للمدير، ولا رابط بوابة
 s=await screen(seedFor(sl));assert.ok(await until(()=>s.stored().readSid===A&&s.row(cu1)));assert.ok(await until(()=>s.stored().cst&&s.stored().cst.stats[cu1]),'the seller reads the stats');
 await s.press(s.row(cu1));assert.ok(await until(()=>s.$('#cp_n')));assert.equal(s.btn('رابط البوابة'),undefined,'the portal link is the owner\'s');
 await s.press(s.btn('مراسلة واتساب'));assert.ok(await until(()=>s.btn('تجهيز للمدير')));s.w.__off=true;const q3=s.stored().outbox.length;await s.press(s.btn('تجهيز للمدير'));
 assert.ok(await until(()=>s.stored().outbox.length===q3+1));assert.equal(s.stored().outbox.at(-1).type,'wa.queue');assert.equal(s.w.__opened,undefined,'not opened on the seller\'s device');
 assert.ok(/جُهّزت الرسالة في قائمة المدير/.test(s.text()));s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0));s.w.close();
 // البائع دون اتصال ورمز البوابة على الجهاز (الخادم لا يرسله إلا للمالك): لا زر
 s=await screen(seedFor(sl,x=>{x.cu=[{id:cu1,name:'زينب عبد الله',phone:'9647902223141',active:1,token:'tk-seen'}];x.readSid=A}),'/app/customers',true);
 await s.press(s.row(cu1));assert.ok(await until(()=>s.$('#cp_n')&&s.btn('مراسلة واتساب')));assert.equal(s.btn('رابط البوابة'),undefined,'not for the seller even with a token');s.w.close();
 // 7) المحاسب: لا شاشة ولا قراءة ولا قسم
 s=await screen(seedFor(ac));assert.ok(await until(()=>/الزبائن للمالك ومدير الفرع والبائع\./.test(s.text())));await wait(300);
 assert.ok(!s.w.__req.some(u=>/\/customers\//.test(u)),'no customers request');assert.ok(![...s.d.querySelectorAll('nav[aria-label=الأقسام] a')].some(a=>a.textContent==='الزبائن'),'no section');s.w.close();
 // 8) قبل القراءة الأولى: لا كتابة
 s=await screen(seedFor(r,x=>{x.cu=[{id:cu2,name:'حسين كاظم',phone:'',active:1}]}),'/app/customers',true);
 assert.ok(await until(()=>/لم تُقرأ بيانات المتجر على هذا الجهاز بعد/.test(s.text())));assert.equal(s.btn('+ زبون'),undefined,'no add before the first read');
 await s.press(s.row(cu2));assert.ok(await until(()=>s.$('#cp_n')));assert.equal(s.btn('تعديل'),undefined);assert.equal(s.btn('مراسلة واتساب'),undefined);s.w.close();
 srv.close();console.log('app-customers OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
