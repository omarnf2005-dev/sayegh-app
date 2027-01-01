// M3.4.4 (خطة M3.4): الفواتير /app/invoices في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: فواتير الخادم بمعرّف عمليتها
// (/invoices?op=1) والمحلية «بانتظار الترقيم» أولاً، والأحدث أولاً، والبحث والتصفية بالنوع واليوم كما ivl الحقيقية في القديمة (الأرقام
// نفسها بالترتيب نفسه)، و«لا فواتير»، وأول 150، ونوع الفاتورة والدفع بالبطاقة والقطع في كل سطر، و«عرض / طباعة» يفتح الإيصال نفسه برقمه
// أو «يُعطى الرقم النهائي عند المزامنة» ثم يعود، والطباعة، وتبويب «الفواتير» في البيع والاستبدال، والبائع يرى فواتيره وحده، والمحاسب يرى الكل
// بلا تبويبات البيع ولا شكر واتساب، وتنبيه ما قبل القراءة الأولى.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const OLDUI=require('../test-pg/lib/old-ui.cjs'); // M4.1.2: القديمة من نسختها المجمّدة، مرجعاً للمقارنة بعد حذفها
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const fm=n=>Math.round(n).toLocaleString('en-US');
const ymd=t=>{const d=new Date(t);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الفواتير',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(!fn)return s.getItem(C.KEY);const o=JSON.parse(s.getItem(C.KEY));fn(o);return JSON.stringify(o)};
 const client=x=>{const s=mem();C.applyLogin(s,x);return {s,api:C.createApi((u,o)=>fetch(u,o),()=>C.load(s).auth.token,base)}};
 const O=client(r),T=(await call('GET','/state',null,r.token)).origins[0].name,id={ring:C.uid(),neck:C.uid(),ear:C.uid()};
 C.enqueue(O.s,'price.set',{prices:{18:98000,21:121000,24:141000}});
 C.enqueue(O.s,'item.add',{item:{id:id.ring,name:'خاتم الفواتير',w:4,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(O.s,'item.add',{item:{id:id.neck,name:'قلادة الفواتير',w:10.5,k:21,origin:T,stamped:true,status:'جديد',note:''}});
 C.enqueue(O.s,'item.add',{item:{id:id.ear,name:'حلق البائع',w:3,k:18,origin:T,stamped:true,status:'جديد',note:''}});
 const sRing=C.enqueue(O.s,'sale',{item_ids:[id.ring],pay:'cash',received:true});
 const sNeck=C.enqueue(O.s,'sale',{item_ids:[id.neck],pay:'card',card_no:'55-POS',received:true});
 const sScrap=C.enqueue(O.s,'scrap.buy',{w:2,k:21,price:111000,received:true});
 assert.equal((await C.pushAll(O.s,O.api)).applied,7);
 const Se=client(se),sEar=C.enqueue(Se.s,'sale',{item_ids:[id.ear],pay:'cash',received:true});assert.equal((await C.pushAll(Se.s,Se.api)).applied,1);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,off=false,at='/app/invoices')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__printed=0;w.print=()=>{w.__printed++};w.open=()=>null;
   w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d.querySelector('main'))=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const put=fn=>{const x=stored();fn(x);w.localStorage.setItem(C.KEY,JSON.stringify(x));w.dispatchEvent(new w.Event('dhahab:store'))};
  const rows=()=>[...d.querySelectorAll('section[aria-label="الفواتير"] li')];
  return {w,d,$,set,click,press,btn,stored,put,rows,nos:()=>rows().map(l=>l.dataset.no||l.dataset.op),text:()=>$('main').textContent}};
 // القديمة الحقيقية: ivl بالتصفية نفسها على التخزين نفسه
 const oldList=async(state,f)=>{
  const old=new JSDOM(OLDUI.oldIndex(),{url:base+'/',runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=()=>Promise.reject(new TypeError('offline'));w.localStorage.setItem(C.KEY,JSON.stringify(state))}});
  await wait(300);const out=JSON.parse(old.window.eval(`IVF=${JSON.stringify(f)};ivl();JSON.stringify(IV_.map(x=>x.no||x.op_id))`));old.window.close();return out};

 // 1) المالك: فواتير الخادم بمعرّف عمليتها، ومحلية بانتظار الترقيم أولاً
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.rows().length===4),'the four invoices of the store');
 const srv4=s.stored().invS;assert.deepEqual(srv4.map(v=>v.op_id).sort(),[sRing.op_id,sNeck.op_id,sScrap.op_id,sEar.op_id].sort(),'read with their operation ids');
 assert.equal(s.d.querySelector('nav[aria-label="البيع والاستبدال"] [aria-current=page]').textContent,'الفواتير');
 assert.ok(/آخر 7 أيام — نسخ غير قابلة للتعديل/.test(s.$('h1').textContent));
 s.w.__off=true;const pend=C.uid(),now=Date.now()+60000;
 s.put(x=>{x.outbox.push({op_id:pend,type:'sale',payload:{},t:now,store:A});x.invL.unshift({op_id:pend,no:null,type:'sale',t:now,by:'أحمد',lines:[{item:{name:'سوار محلي',w:7,k:21,origin:T},gp:121000,metal:847000,wage:0,stamp:0,total:847000}],total:847000,pay:'cash'})});
 assert.ok(await until(()=>s.rows().length===5&&/⏳ بانتظار الترقيم/.test(s.rows()[0].textContent)),'the local invoice first, awaiting its number');
 const byOp=o=>srv4.find(v=>v.op_id===o).no,neckRow=s.rows().find(l=>l.dataset.op===sNeck.op_id);
 assert.ok(/POS/.test(neckRow.textContent)&&/قلادة الفواتير 10\.5غ/.test(neckRow.textContent)&&neckRow.textContent.includes(fm(srv4.find(v=>v.op_id===sNeck.op_id).total)),'type, card, pieces and total');
 assert.ok(/شراء كسر/.test(s.rows().find(l=>l.dataset.op===sScrap.op_id).textContent)&&!/POS/.test(s.rows().find(l=>l.dataset.op===sRing.op_id).textContent));
 // 2) البحث والتصفية كما ivl في القديمة
 const today=ymd(Date.now()),yday=ymd(Date.now()-864e5);
 for(const f of [{q:'',t:'',d:''},{q:'',t:'scrap',d:''},{q:'',t:'sale',d:''},{q:'قلادة',t:'',d:''},{q:'علي',t:'',d:''},{q:byOp(sRing.op_id),t:'',d:''},{q:'',t:'',d:today},{q:'',t:'sale',d:yday},{q:'حلق',t:'scrap',d:''}]){
  s.set('#iv_q',f.q);s.set('#iv_t',f.t);s.set('#iv_d',f.d);await wait(80);
  const want=await oldList(s.stored(),f);assert.deepEqual(s.nos(),want,'as the old list: '+JSON.stringify(f));
  if(!want.length)assert.ok(/لا فواتير/.test(s.text()));
 }
 assert.deepEqual((await oldList(s.stored(),{q:'',t:'scrap',d:''})),[byOp(sScrap.op_id)],'a real filter, not an empty one');
 s.set('#iv_q','');s.set('#iv_t','');s.set('#iv_d','');assert.ok(await until(()=>s.rows().length===5));
 // 3) الإيصال برقمه، والطباعة، والرجوع؛ والمحلية بلا رقم
 await s.press(s.btn('عرض / طباعة',s.rows().find(l=>l.dataset.op===sNeck.op_id)));assert.ok(await until(()=>s.text().includes('رقم '+byOp(sNeck.op_id))&&/عملية الجهاز 55-POS/.test(s.text())),'the same receipt, with its number');
 assert.ok(s.rows().length===0,'the receipt in place of the list');await s.press(s.btn('طباعة'));assert.equal(s.w.__printed,1);
 await s.press(s.btn('رجوع إلى الفواتير'));assert.ok(await until(()=>s.rows().length===5),'back to the list');
 await s.press(s.btn('عرض / طباعة',s.rows()[0]));assert.ok(await until(()=>/يُعطى الرقم النهائي عند المزامنة/.test(s.text())&&/سوار محلي/.test(s.text())));await s.press(s.btn('رجوع إلى الفواتير'));
 // 4) أول 150
 s.put(x=>{for(let i=0;i<160;i++)x.invS.push({op_id:'f'+i,no:'S-F'+i,type:'sale',t:Date.now()-3600e3-i*1000,by:'أحمد',lines:[{item:{name:'قطعة',w:1,k:21,origin:T}}],total:1,pay:'cash'})});
 assert.ok(await until(()=>s.rows().length===150),'the first 150, as the old list');assert.deepEqual(s.nos(),await oldList(s.stored(),{q:'',t:'',d:''}));
 assert.equal(s.rows()[0].dataset.op,pend,'the newest first');s.w.close();
 // 5) البائع: فواتيره وحده من الخادم
 s=await screen(seedFor(se));assert.ok(await until(()=>s.stored().readSid===A&&s.rows().length===1));
 assert.deepEqual([s.rows()[0].dataset.op,s.stored().invS[0].by],[sEar.op_id,'علي']);assert.ok(s.d.querySelector('nav[aria-label="البيع والاستبدال"]'),'the sale tabs');s.w.close();
 // 6) المحاسب: الكل، بلا تبويبات البيع ولا شكر واتساب
 s=await screen(seedFor(ac));assert.ok(await until(()=>s.stored().readSid===A&&s.rows().length===4));assert.equal(s.d.querySelector('nav[aria-label="البيع والاستبدال"]'),null,'no sale tabs');
 await s.press(s.btn('عرض / طباعة',s.rows().find(l=>l.dataset.op===sRing.op_id)));assert.ok(await until(()=>s.text().includes('رقم '+byOp(sRing.op_id))));
 assert.equal(s.btn('شكر عبر واتساب'),undefined);s.w.close();
 // 7) قبل القراءة الأولى
 s=await screen(seedFor(r),true);assert.ok(/لم تُقرأ بيانات المتجر على هذا الجهاز بعد/.test(s.text())&&/لا فواتير/.test(s.text()));s.w.close();
 srv.close();console.log('app-invoices OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
