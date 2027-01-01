// INV.7 (docs/migration-plan.md «12. INV»): شاشة مرتجع البيع في /app/invoices في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/.
// يثبت: «مرتجع» لفاتورة البيع المرقّمة للمالك وحده بين أدوار الفرع الرئيسي، ولا مرتجع لورقة الكسر ولا للفاتورة المحلية، ورفض بلا قطعة قبل
// الطابور برسالة الخادم، والمبلغ المردود كما بيعت القطع المختارة، والتأكيد بالمبلغ وعدد القطع وإلغاؤه، وsale.return في الطابور بمعرّف
// الفاتورة 'inv-' + op_id، ثم رقم R ووسمه في الفاتورة والقطعة «جديد» في الخادم، والقطعة المرتجعة برقم مرتجعها لا تُختار، وما بقي يُرجع
// بعدها ثم يختفي الزر، وورقة المرتجع المطبوعة من وسمه (INV.6)، و«مرتجع بانتظار المزامنة» دون اتصال، ومدير الفرع في فرعه وحده، والبائع والمحاسب بلا زر.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),FM=require('../web/src/app/format.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات المرتجع',name:'أحمد',password:'owner-pass-1'})).store_id;
 const login=(name,password)=>call('POST','/auth/login',{store_id:A,name,password});
 const o=await login('أحمد','owner-pass-1');
 db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('b2',?,'الكرادة',1)").run(A);
 for(const [name,role,branch_id] of [['كريم','manager','b2'],['علي','seller','main'],['سارة','accountant','main']])assert.ok((await call('POST','/users',{name,role,password:name+'-pass-1',branch_id},o.token)).ok!==false);
 const mg=await login('كريم','كريم-pass-1'),se=await login('علي','علي-pass-1'),ac=await login('سارة','سارة-pass-1');
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const client=x=>{const s=mem();C.applyLogin(s,x);return {s,api:C.createApi((u,op)=>fetch(u,op),()=>C.load(s).auth.token,base)}};
 const O=client(o),T=(await call('GET','/state',null,o.token)).origins[0].name,id={ring:C.uid(),neck:C.uid(),ear:C.uid()};
 C.enqueue(O.s,'price.set',{prices:{18:98000,21:121000,24:141000}});
 C.enqueue(O.s,'item.add',{item:{id:id.ring,name:'خاتم المرتجع',w:4,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(O.s,'item.add',{item:{id:id.neck,name:'قلادة المرتجع',w:10.5,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 const sale2=C.enqueue(O.s,'sale',{item_ids:[id.ring,id.neck],pay:'cash',received:true});
 C.enqueue(O.s,'scrap.buy',{w:2,k:21,price:111000,received:true});
 assert.equal((await C.pushAll(O.s,O.api)).applied,5);
 const M=client(mg);C.enqueue(M.s,'item.add',{item:{id:id.ear,name:'حلق الكرادة',w:3,k:18,origin:T,stamped:true,status:'جديد',note:''}});
 const saleB2=C.enqueue(M.s,'sale',{item_ids:[id.ear],pay:'cash',received:true});assert.equal((await C.pushAll(M.s,M.api)).applied,2);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,off=false)=>{
  const html=(await (await fetch(base+'/app/invoices')).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+'/app/invoices',runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__yes=true;w.confirm=(m)=>{w.__asked=m;return w.__yes};w.print=()=>{};w.open=()=>null;
   w.fetch=(u,op)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),op&&{...op,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d.querySelector('main'))=>root&&[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const put=fn=>{const x=stored();fn(x);w.localStorage.setItem(C.KEY,JSON.stringify(x));w.dispatchEvent(new w.Event('dhahab:store'))};
  const row=op=>d.querySelector(`section[aria-label="الفواتير"] li[data-op="${op}"]`);
  const panel=()=>$('section[aria-labelledby="rt_h"]');
  const pick=async iid=>{const c=panel().querySelector(`li[data-item="${iid}"] input[type=checkbox]`);assert.ok(c&&!c.disabled,'pickable '+iid);await wait(40);click(c)};
  return {w,d,$,click,press,btn,stored,put,row,panel,pick,text:()=>$('main').textContent}};
 const invOf=async(t,op)=>(await call('GET','/invoices?op=1',null,t)).rows.find(v=>v.op_id===op);
 const inv2=await invOf(o.token,sale2.op_id),lineOf=iid=>inv2.lines.find(l=>l.item.id===iid).total;
 const status=async iid=>db.prepare('SELECT status FROM items WHERE store_id=? AND id=?').get(A,iid).status;

 // 1) المالك: «مرتجع» للبيع المرقّم وحده، والرفض بلا قطعة، والمبلغ، والتأكيد وإلغاؤه
 let s=await screen(seedFor(o));assert.ok(await until(()=>s.stored().readSid===A&&s.row(sale2.op_id)&&s.row(saleB2.op_id)),'read');
 const scrapRow=[...s.d.querySelectorAll('section[aria-label="الفواتير"] li')].find(l=>l.textContent.includes('شراء كسر'));
 assert.ok(scrapRow&&!s.btn('مرتجع',scrapRow),'no return for a scrap sheet');
 assert.ok(s.btn('مرتجع',s.row(sale2.op_id))&&s.btn('مرتجع',s.row(saleB2.op_id)),'the owner returns in every branch');
 await s.press(s.btn('مرتجع',s.row(sale2.op_id)));assert.ok(await until(()=>s.panel()));
 assert.equal(s.panel().querySelector('h2').textContent,'مرتجع من الفاتورة '+inv2.no);
 assert.ok(s.panel().textContent.includes('اختر القطع التي يعيدها الزبون. يُردّ ما بيعت به نقداً، وتعود القطع إلى المخزون «جديد».'));
 const sum=()=>[...s.panel().querySelectorAll('div')].find(x=>x.firstChild&&x.firstChild.textContent==='المبلغ المردود نقداً').lastChild.textContent;
 assert.equal(sum(),'0 د.ع');
 await s.press(s.btn('اعتماد المرتجع',s.panel()));assert.ok(await until(()=>s.panel().textContent.includes('اختر القطع المرتجعة')),'refused before the queue');
 assert.equal(C.mine(s.stored()).length,0,'nothing queued');
 await s.pick(id.ring);assert.ok(await until(()=>sum()===FM.f(lineOf(id.ring))+' د.ع'),'the refund is what the piece sold for');
 assert.ok(!s.panel().textContent.includes('اختر القطع المرتجعة'),'the error is cleared on a pick');
 s.w.__yes=false;await s.press(s.btn('اعتماد المرتجع',s.panel()));await wait(150);
 assert.equal(s.w.__asked,'سيُردّ '+FM.f(lineOf(id.ring))+' د.ع نقداً، وتعود 1 قطعة إلى المخزون. لا يُلغى المرتجع بعد اعتماده.');
 assert.equal(C.mine(s.stored()).length,0,'declined: nothing queued');
 // 2) دون اتصال: في الطابور بمعرّف الفاتورة، ثم «مرتجع بانتظار المزامنة» ولا زر
 s.w.__off=true;s.w.__yes=true;await s.press(s.btn('اعتماد المرتجع',s.panel()));
 assert.ok(await until(()=>s.panel().textContent.includes('سُجّل المرتجع. يُعطى رقمه عند المزامنة، ويظهر في الفاتورة.')));
 assert.deepEqual(C.mine(s.stored()).map(x=>[x.type,x.payload]),[['sale.return',{invoice_id:'inv-'+sale2.op_id,item_ids:[id.ring]}]]);
 assert.ok(!s.btn('اعتماد المرتجع',s.panel()),'done: no second press');
 await s.press(s.btn('رجوع إلى الفواتير',s.panel()));assert.ok(await until(()=>s.row(sale2.op_id)));
 assert.ok(s.row(sale2.op_id).textContent.includes('مرتجع بانتظار المزامنة')&&!s.btn('مرتجع',s.row(sale2.op_id)),'pending: no second return');
 // 3) المزامنة: رقم R ووسمه، والقطعة «جديد»، وما بقي يُرجع
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));
 const ret1=await (async()=>{let x;assert.ok(await until(async()=>!C.mine(s.stored()).length&&(x=(await call('GET','/returns',null,o.token)).rows[0])),'applied on the server');return x})();
 assert.match(ret1.no,/^R-1-\d{4}-00001$/);assert.deepEqual([ret1.invoice_no,ret1.total,ret1.items],[inv2.no,lineOf(id.ring),[id.ring]]);
 assert.equal(await status(id.ring),'جديد');assert.equal(await status(id.neck),'مباع');
 assert.ok(await until(()=>s.row(sale2.op_id).textContent.includes('مرتجع '+ret1.no)&&!s.row(sale2.op_id).textContent.includes('بانتظار المزامنة')),'the R number on the invoice');
 await s.press(s.btn('مرتجع',s.row(sale2.op_id)));assert.ok(await until(()=>s.panel()));
 const ringBox=s.panel().querySelector(`li[data-item="${id.ring}"]`);
 assert.ok(ringBox.querySelector('input').disabled&&ringBox.textContent.includes('أُرجعت ('+ret1.no+')'),'returned: not pickable');
 await s.pick(id.neck);assert.ok(await until(()=>sum()===FM.f(lineOf(id.neck))+' د.ع'));
 await s.press(s.btn('اعتماد المرتجع',s.panel()));assert.ok(await until(async()=>(await call('GET','/returns',null,o.token)).rows.length===2));
 await s.press(s.btn('رجوع إلى الفواتير',s.panel()));
 assert.ok(await until(()=>!C.mine(s.stored()).length&&s.row(sale2.op_id).querySelectorAll('span').length&&(s.row(sale2.op_id).textContent.match(/مرتجع R-/g)||[]).length===2),'two returns tagged');
 assert.ok(!s.btn('مرتجع',s.row(sale2.op_id)),'all returned: no button');assert.equal(await status(id.neck),'جديد');
 // 3ب) INV.6: ورقة المرتجع المطبوعة من وسمه
 const tagBtn=s.row(sale2.op_id).querySelector(`button[data-ret="${ret1.no}"]`);assert.ok(tagBtn,'the tag opens the note');await s.press(tagBtn);
 assert.ok(await until(()=>s.$('section[aria-labelledby="rn_t"]')));const nt=s.$('section[aria-labelledby="rn_t"]');
 assert.equal(nt.querySelector('h2').textContent,'مرتجع بيع');assert.equal(s.$('#rn_no').textContent,'رقم '+ret1.no);assert.equal(s.$('#rn_inv').textContent,'عن الفاتورة '+inv2.no);
 assert.ok(nt.textContent.includes('مجوهرات المرتجع'),'the store head');
 assert.deepEqual([...nt.querySelectorAll('[data-line]')].map(x=>x.textContent),['خاتم المرتجع · 4 غ · عيار 21 · '+T+FM.f(lineOf(id.ring))],'the returned piece only, as sold');
 assert.ok(nt.textContent.includes('المبلغ المردود نقداً'+FM.f(ret1.total)+' د.ع'));
 assert.equal(s.$('#rn_line').textContent,'يُردّ المبلغ نقداً الآن، وتعود القطع إلى المخزون. لا تُعدَّل فاتورة البيع، ويُكتب مرتجع برقم جديد.','the owner\'s line');
 assert.ok(nt.textContent.includes('نسخة رقمية غير قابلة للتعديل.')&&nt.classList.contains('print-area'));
 // L.13.3b: رمز التحقق على مستند المرتجع، من الخادم (المرتجع لا يُطبع قبل رقمه)
 {const vq=nt.querySelector('[data-verify]');assert.ok(vq&&vq.querySelector('svg path'),'the QR on the return note');const tok=vq.dataset.verify.split('/r/')[1];assert.match(tok,/^[0-9a-f]{32}$/);
  const vh=await (await fetch(vq.dataset.verify)).text();assert.ok(vh.includes('مرتجع بيع')&&vh.includes('رقم '+ret1.no),'its page');}
 let printed=0;s.w.print=()=>{printed++};await s.press(s.btn('طباعة',nt));assert.equal(printed,1);
 await s.press(s.btn('رجوع إلى الفواتير',nt));assert.ok(await until(()=>s.row(sale2.op_id)&&!s.$('section[aria-labelledby="rn_t"]')),'back to the list');
 // 4) الفاتورة المحلية بلا رقم لا تُرجع
 s.put(x=>{x.invL=[{op_id:'local-1',no:null,type:'sale',t:Date.now(),by:'أحمد',lines:[{item:{id:'x1',name:'محلية',w:1,k:21,origin:T},total:1}],total:1,pay:'cash'}]});
 assert.ok(await until(()=>s.row('local-1')));assert.ok(!s.btn('مرتجع',s.row('local-1')),'not before the number');s.w.close();

 // 5) مدير الفرع: فاتورة فرعه، ولا زر لفاتورة فرع آخر على جهازه
 s=await screen(seedFor(mg));assert.ok(await until(()=>s.stored().readSid===A&&s.row(saleB2.op_id)));
 assert.ok(!s.row(sale2.op_id),'the server gives the manager their branch only');assert.ok(s.btn('مرتجع',s.row(saleB2.op_id)));
 const other=JSON.parse(JSON.stringify(s.stored().invS.find(v=>v.op_id===saleB2.op_id)));
 s.put(x=>{x.invS=[...x.invS,{...other,op_id:'other-br',no:'S-1-2026-09999',branch_id:'main'}]});
 assert.ok(await until(()=>s.row('other-br')));assert.ok(!s.btn('مرتجع',s.row('other-br')),'another branch: no button');s.w.close();

 // 6) البائع والمحاسب بلا زر (والمحاسب يرى فواتير فرعه)
 for(const x of [se,ac]){s=await screen(seedFor(x));assert.ok(await until(()=>s.stored().readSid===A&&s.d.querySelector('section[aria-label="الفواتير"]')));await wait(150);
  if(x===ac)assert.ok(s.row(sale2.op_id),'the accountant sees the invoice');assert.equal(s.btn('مرتجع'),undefined,x.user.role+': no return');s.w.close()}

 // 7) مرتجع لفاتورة أقدم من 7 أيام (قرار المالك 2026-12-31: «2أ»): تُوجد برقمها من الخادم حتى سنة، وتفتح شاشة المرتجع نفسها
 // H1 (المراجعة الهندسية 2027-01-01): enqueue يختم بالساعة الفعّالة (لا تعود إلى الوراء)، فالفاتورة القديمة يُرجع وقت عمليتها في الطابور قبل إرسالها
 const ago=async(days,fn)=>{const op=fn();C.update(O.s,x=>{const q=x.outbox.find(y=>y.op_id===op.op_id);q.t-=days*864e5});op.t-=days*864e5;return op};
 const oldId=C.uid(),oldestId=C.uid();
 C.enqueue(O.s,'item.add',{item:{id:oldId,name:'سوار قديم',w:6,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(O.s,'item.add',{item:{id:oldestId,name:'سوار أقدم',w:5,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 assert.equal((await C.pushAll(O.s,O.api)).applied,2);
 const saleOld=await ago(30,()=>C.enqueue(O.s,'sale',{item_ids:[oldId],pay:'cash',received:true}));
 const saleOldest=await ago(400,()=>C.enqueue(O.s,'sale',{item_ids:[oldestId],pay:'cash',received:true}));
 assert.equal((await C.pushAll(O.s,O.api)).applied,2);
 const noOf=op=>db.prepare('SELECT no FROM invoices WHERE store_id=? AND id=?').get(A,'inv-'+op).no,oldNo=noOf(saleOld.op_id),oldestNo=noOf(saleOldest.op_id);
 s=await screen(seedFor(o));assert.ok(await until(()=>s.stored().readSid===A&&s.row(sale2.op_id)));
 assert.ok(!s.row(saleOld.op_id),'not in the 7-day list');
 const oldBox=()=>s.$('section[aria-labelledby="iv_old_h"]');
 assert.equal(oldBox().querySelector('h2').textContent,'مرتجع لفاتورة أقدم من 7 أيام');
 const input=s.$('#iv_old');assert.equal(input.getAttribute('placeholder'),'رقم الفاتورة');
 const type=async v=>{const set=Object.getOwnPropertyDescriptor(s.w.HTMLInputElement.prototype,'value').set;set.call(input,v);input.dispatchEvent(new s.w.Event('input',{bubbles:true}));await wait(60)};
 assert.ok(s.btn('بحث',oldBox()).disabled,'nothing typed: no search');
 for(const [v,why] of [['S-9-2026-99999','an unknown number'],[oldestNo,'older than a year']]){
  await type(v);await s.press(s.btn('بحث',oldBox()));
  assert.ok(await until(()=>oldBox().textContent.includes('لا فاتورة بيع بهذا الرقم في آخر سنة')),why);assert.ok(!s.panel(),why+': no panel')}
 s.w.__off=true;await type(oldNo);await s.press(s.btn('بحث',oldBox()));
 assert.ok(await until(()=>oldBox().textContent.includes('يتطلب اتصالاً بالإنترنت')),'offline');s.w.__off=false;
 await type(' '+oldNo+' ');await s.press(s.btn('بحث',oldBox()));assert.ok(await until(()=>s.panel()),'found by its number');
 assert.equal(s.panel().querySelector('h2').textContent,'مرتجع من الفاتورة '+oldNo);
 await s.pick(oldId);await s.press(s.btn('اعتماد المرتجع',s.panel()));
 assert.ok(await until(async()=>(await call('GET','/returns?from=0',null,o.token)).rows.some(r=>r.invoice_no===oldNo)),'the return of the older invoice on the server');
 assert.equal(await status(oldId),'جديد');s.w.close();
 // مدير الفرع: فاتورة فرع آخر لا تُوجد؛ والبائع والمحاسب بلا هذا القسم
 s=await screen(seedFor(mg));assert.ok(await until(()=>s.stored().readSid===A&&s.$('#iv_old')));
 const mIn=s.$('#iv_old'),mset=Object.getOwnPropertyDescriptor(s.w.HTMLInputElement.prototype,'value').set;mset.call(mIn,oldNo);mIn.dispatchEvent(new s.w.Event('input',{bubbles:true}));await wait(60);
 await s.press(s.btn('بحث',s.$('section[aria-labelledby="iv_old_h"]')));
 assert.ok(await until(()=>s.$('section[aria-labelledby="iv_old_h"]').textContent.includes('لا فاتورة بيع بهذا الرقم في آخر سنة')),'another branch: not found');s.w.close();
 for(const x of [se,ac]){s=await screen(seedFor(x));assert.ok(await until(()=>s.stored().readSid===A&&s.d.querySelector('section[aria-label="الفواتير"]')));await wait(100);assert.ok(!s.$('#iv_old'),x.user.role+': no older-invoice search');s.w.close()}

 srv.close();console.log('app-return OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
