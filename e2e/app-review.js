// M3.9.3 (خطة M3.9، القرار 5): «المراجعة» /app/review في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: العمليات التي
// رُفضت أو تعارضت عند المزامنة بوسمها ورسالة الخادم، و«تمت المراجعة» تحذفها من التخزين المشترك، وتعارضات الخادم المفتوحة للمالك بنوع
// العملية بالعربية وسببها، و«تمت المعالجة» في الخادم ثم القراءة، ودون اتصال رسالة، وسجل المزامنة بوسومه، والبائع بلا تعارضات ولا طلبها،
// والمحاسب بلا شاشة، وفي قسم «الإدارة».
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات المراجعة',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سلمى',role:'accountant',password:'acct-pass-123'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سلمى',password:'acct-pass-123'});
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name,i1=C.uid(),i2=C.uid();
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});
 for(const [id,name] of [[i1,'قلادة'],[i2,'سوار']])C.enqueue(ns,'item.add',{item:{id,name,w:5,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 assert.equal((await C.pushAll(ns,napi)).applied,3);await C.pullState(ns,napi);
 const pay=id=>S.salePayload(C.load(ns),{...S.emptyCart(),ids:[id],ok:true});
 // جهاز آخر باع القطعتين قبل أن تصل عمليات هذا الجهاز
 const later=[pay(i1),pay(i2)];C.enqueue(ns,'sale',later[0]);C.enqueue(ns,'sale',later[1]);assert.equal((await C.pushAll(ns,napi)).applied,2);
 const op=(type,payload)=>({op_id:C.uid(),type,payload,t:Date.now(),sid:A});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(fn)C.update(s,fn);return s.getItem(C.KEY)};
 // البيعان بفاتورتيهما المحليتين كما يضعهما sell()، فتعرض «المراجعة» قطعة كل بيع مرفوض ووزنها وعيارها والإجمالي
 const localInv=(o,name,total)=>({op_id:o.op_id,no:null,type:'sale',t:o.t,by:'أحمد',lines:[{item:{id:C.uid(),name,w:5,k:21},total}],total,pay:'cash'});
 const queued=x=>{const a=op('sale',later[0]),b=op('sale',later[1]);x.outbox.push(a,b,op('customer.set',{id:C.uid(),name:'زبون',phone:'123'}),op('price.set',{prices:{18:98000,21:122000,24:141000}}));x.invL.push(localInv(a,'قلادة',612000),localInv(b,'سوار',612500))};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,url='/app/review',off=false)=>{
  const html=(await (await fetch(base+url)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+url,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__req=[];w.fetch=(u,o)=>{w.__req.push(String(u));return w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d)=>[...root.querySelectorAll('main button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const sec=id=>$('#'+id).closest('section');
  return {w,d,$,click,press,btn,stored,sec,text:()=>$('main').textContent}};

 // 1) المالك: المزامنة ترفض عمليتين وتتعارض اثنتان، وتنجح واحدة
 let s=await screen(seedFor(r,queued));assert.ok(await until(()=>s.stored().outbox.length===0&&s.stored().rej.length===3&&s.stored().readSid===A,15000),'synced: '+JSON.stringify(s.stored().rej));
 assert.equal(s.d.querySelector('nav[aria-label=الأقسام] [aria-current=page]').textContent,'الإدارة','in the admin section');
 const rejRows=()=>[...s.sec('rv_r').querySelectorAll('li')].map(x=>x.textContent);
 assert.ok(await until(()=>rejRows().length===3),'three to review');
 assert.ok(rejRows().filter(t=>/^بيع\s*تعارض\s*بيعت مسبقاً: /.test(t)).length===2,'the conflicts with the server\'s message: '+rejRows());
 assert.ok(rejRows().some(t=>/^customer\.set\s*مرفوضة\s*رقم واتساب غير صالح/.test(t)),'the refused one: '+JSON.stringify(rejRows()));
 const invRows=()=>[...s.sec('rv_r').querySelectorAll('[data-rej-inv]')].map(x=>x.textContent);
 assert.deepEqual(invRows().sort(),['سوار · 5 غ · عيار 21 · 612,500 د.عالإجمالي: 612,500 د.ع','قلادة · 5 غ · عيار 21 · 612,000 د.عالإجمالي: 612,000 د.ع'],'each refused sale with its piece, weight, carat and total: '+JSON.stringify(invRows()));
 assert.ok(s.stored().invL.length===0,'the local invoices left as before');
 assert.ok(/سجل المزامنة \(آخر 4\)/.test(s.sec('rv_s').textContent));const slText=s.sec('rv_s').textContent;assert.ok(/نجحت\s*تحديث سعر/.test(slText)&&/تعارض\s*بيع/.test(slText)&&/فشلت\s*customer\.set/.test(slText),slText);
 // تعارضات الخادم المفتوحة
 assert.ok(await until(()=>s.sec('rv_c').querySelectorAll('li').length===2),'two open conflicts');
 assert.ok(/^بيع · ITEM_ALREADY_SOLD/.test(s.sec('rv_c').querySelector('li').textContent),'the operation in Arabic and the reason');
 // «تمت المراجعة»: من التخزين المشترك
 const refused=s.stored().rej.find(x=>x.status==='rejected');await s.press(s.btn('تمت المراجعة',[...s.sec('rv_r').querySelectorAll('li')].find(x=>/مرفوضة/.test(x.textContent))));
 assert.ok(await until(()=>s.stored().rej.length===2&&!s.stored().rej.some(x=>x.msg===refused.msg)),'removed from the shared storage');assert.equal(rejRows().length,2);
 // «تمت المعالجة» في الخادم ثم القراءة
 const cid=s.stored().cf[0].id;await s.press(s.btn('تمت المعالجة',s.$(`[data-cf="${cid}"]`)));
 assert.ok(await until(()=>s.stored().cf.length===1&&!s.$(`[data-cf="${cid}"]`)),'resolved and read again');
 const open1=(await call('GET','/conflicts',null,r.token)).rows;assert.equal(open1.length,1);assert.notEqual(open1[0].id,cid,'on the server');
 // دون اتصال: رسالة، والتعارض باقٍ
 s.w.__off=true;await s.press(s.btn('تمت المعالجة'));assert.ok(await until(()=>/يتطلب اتصالاً بالإنترنت/.test(s.sec('rv_c').textContent)));assert.equal(s.stored().cf.length,1);
 s.w.__off=false;await s.press(s.btn('تمت المراجعة'));await s.press(s.btn('تمت المراجعة'));assert.ok(await until(()=>/لا شيء بحاجة لمراجعة ✓/.test(s.sec('rv_r').textContent)),'nothing left');assert.deepEqual(s.stored().rej,[]);s.w.close();
 // «عرض المزيد»: 501 تعارض مفتوح، والصفحة 500 كما moreCf
 {const st=db.prepare("INSERT INTO conflicts(store_id,op_id,reason,op,status,t) VALUES(?,?,'سبب',?,'open',1)");db.exec('BEGIN');for(let i=0;i<500;i++)st.run(A,'op'+i,JSON.stringify({type:'sale'}));db.exec('COMMIT')}
 s=await screen(seedFor(r));const cfn=()=>s.sec('rv_c').querySelectorAll('li').length;assert.ok(await until(()=>cfn()===500&&s.stored()._n_cf),'the first page');
 s.w.__off=true;await s.press(s.btn('عرض المزيد'));assert.ok(await until(()=>/يتطلب اتصالاً بالإنترنت/.test(s.sec('rv_c').textContent)),'offline');assert.equal(cfn(),500);
 s.w.__off=false;await s.press(s.btn('عرض المزيد'));assert.ok(await until(()=>cfn()===501&&!s.btn('عرض المزيد')),'the next page');assert.equal(s.stored()._n_cf,null);assert.equal(s.stored().cf.length,501);s.w.close();
 // 2) البائع: المرفوضة وسجل المزامنة، بلا تعارضات ولا طلبها
 s=await screen(seedFor(sl,x=>{x.outbox.push(op('price.set',{prices:{21:1}}))}));assert.ok(await until(()=>s.stored().rej.length===1&&s.stored().readSid===A));
 assert.ok(await until(()=>/تحديث سعر\s*مرفوضة/.test(s.sec('rv_r').textContent)),'the seller\'s refused operation: '+s.sec('rv_r').textContent);
 assert.equal(s.$('#rv_c'),null,'no conflicts for the seller');assert.ok(!s.w.__req.some(u=>u.includes('/conflicts')),'no conflicts request');s.w.close();
 // 3) المحاسب
 s=await screen(seedFor(ac));assert.ok(await until(()=>/المراجعة للمالك ومدير الفرع والبائع\./.test(s.text())));s.w.close();
 // 4) H2: بيع دون اتصال بسعر قبل التحديث: يُحفظ بمبلغ الإيصال، وسطر للمالك بالفاتورة والمبلغين (متجر آخر، فلا تمسّه الـ 501 أعلاه)
 {const B=(await call('POST','/auth/register',{store_name:'مجوهرات الفرق',name:'حسن',password:'owner-pass-2'})).store_id,rb=await call('POST','/auth/login',{store_id:B,name:'حسن',password:'owner-pass-2'});
  const now=Date.now(),push1=async(type,payload,t)=>(await call('POST','/sync/push',{device:'d',ops:[{op_id:C.uid(),type,payload,t}]},rb.token)).results[0],iid=C.uid();
  assert.equal((await push1('price.set',{prices:{18:90000,21:100000,24:120000}},now-30*60e3)).status,'applied');
  assert.equal((await push1('price.set',{prices:{18:95000,21:130000,24:125000}},now-20*60e3)).status,'applied');
  assert.equal((await push1('item.add',{item:{id:iid,name:'خاتم',w:5,k:21,origin:T,stamped:true,status:'جديد',note:''}},now-15*60e3)).status,'applied');
  const res=await push1('sale',{item_ids:[iid],pay:'cash',received:true,quote:{total:502000,lines:{[iid]:{gp:100000,fee:0,stamp:2000}}}},now-10*60e3);
  assert.equal(res.status,'applied',JSON.stringify(res));assert.equal(res.total,502000,'the receipt amount');
  s=await screen(seedFor(rb));assert.ok(await until(()=>s.sec('rv_c')&&s.sec('rv_c').querySelectorAll('li').length===1),'one line');
  const li=s.sec('rv_c').querySelector('li').textContent;
  assert.ok(li.startsWith('بيع بسعر قبل التحديث: الفاتورة '+res.invoice_no+'، مبلغ الإيصال ')&&/502/.test(li)&&/652/.test(li),li);s.w.close();}
 srv.close();console.log('app-review OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
