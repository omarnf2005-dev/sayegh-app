// M3.4b.2 (خطة M3.4b): الخزينة /app/treasury في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: المجاميع والجدولان حسب العيار
// والمنشأ كما V.tr الحقيقية في القديمة على التخزين نفسه (صفاً بصف، بالدينار كاملاً)، وأن الأمانات والمسلَّمة لا تدخل، والفرع المختار،
// وتنبيه القطع التي لا سعر لعيارها وأنها لا تدخل القيمة (القرار 1)، وتنبيه الأسعار، وبطاقة الخزينة في الرئيسية إليها، والمحاسب يراها،
// والبائع لا. (M3.4b.3) و«جرّب الشاشة الجديدة» في رئيسية القديمة وخزينتها.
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الخزينة',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(!fn)return s.getItem(C.KEY);const o=JSON.parse(s.getItem(C.KEY));fn(o);return JSON.stringify(o)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const orgs=(await call('GET','/state',null,r.token)).origins.map(o=>o.name),T=orgs[0],U=orgs[1]||orgs[0];
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,22:127333,24:141000}});C.enqueue(ns,'wage.set',{origin:T,k:21,fee:5000});C.enqueue(ns,'wage.set',{origin:U,k:18,fee:4333});C.enqueue(ns,'wage.set',{origin:U,k:22,fee:7000});
 const it=(id,name,w,k,o,x={})=>C.enqueue(ns,'item.add',{item:{id,name,w,k,origin:o,stamped:true,status:'جديد',note:'',...x}});
 it('trs-ring','خاتم',4.6,21,T);it('trs-neck','قلادة',18.4,21,T,{status:'محجوزة',note:'أم علي'});it('trs-ear','حلق',3.25,18,U);it('trs-set','طقم',46.3,22,U,{status:'عند الورشة'});it('trs-bar','سبيكة',10,24,T);it('trs-sold','دبلة',2,21,T);
 C.enqueue(ns,'sale',{item_ids:['trs-sold'],pay:'cash',received:true});C.enqueue(ns,'scrap.buy',{w:3,k:21,price:111000,received:true});
 C.enqueue(ns,'amanah.add',{customer:'زبون',w:7,k:21,due:'2099-01-01',reason:'فحص',name:'سلسلة أمانة'});
 const pr=await C.pushAll(ns,napi);assert.equal(pr.applied,13,JSON.stringify(pr));
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(seed,off=false,at='/app/treasury')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const rows=id=>[...d.querySelectorAll(`section[aria-labelledby=${id}] tbody tr`)].map(t=>[...t.children].map(c=>c.textContent));
  const totals=()=>[...d.querySelectorAll('section[aria-label="المجاميع"] > div')].map(c=>c.lastElementChild.textContent);
  const put=fn=>{const x=stored();fn(x);w.localStorage.setItem(C.KEY,JSON.stringify(x));w.dispatchEvent(new w.Event('dhahab:store'))};
  return {w,d,$,stored,rows,totals,put,text:()=>$('main').textContent}};
 // القديمة الحقيقية: V.tr على التخزين نفسه
 const oldTr=async state=>{
  const old=await JSDOM.fromURL(base+'/old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=()=>Promise.reject(new TypeError('offline'));w.localStorage.setItem(C.KEY,JSON.stringify(state))}});
  await wait(300);const el=old.window.document.createElement('div');el.innerHTML=old.window.eval('V.tr()');
  const tab=t=>[...[...el.querySelectorAll('.card')].find(c=>c.querySelector('h3')?.textContent===t).querySelectorAll('tr')].slice(1).map(r=>[...r.children].map(c=>c.textContent.replace(/^عيار /,'عيار ')));
  const cards=[...el.querySelectorAll('.grid .card .v')].map(v=>v.textContent);old.window.close();return {k:tab('حسب العيار'),o:tab('حسب المنشأ'),cards}};

 // 1) المالك: كما V.tr صفاً بصف
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.rows('tr_k').length===4),'read');
 assert.equal(s.$('h1').textContent,'الخزينة — القيمة الحقيقية بسعر اليوم');
 let o=await oldTr(s.stored());
 assert.deepEqual(s.rows('tr_k'),o.k,'by carat, as V.tr');assert.deepEqual(s.rows('tr_o'),o.o,'by origin, as V.tr');
 assert.deepEqual(s.totals(),o.cards,'the totals, as V.tr');
 assert.ok(!s.rows('tr_k').flat().some(c=>/مليون/.test(c)),'whole dinars');
 assert.equal(s.rows('tr_k').reduce((a,r)=>a+ +r[1],0),6,'ring, necklace, earrings, set, bar and the scrap; not the sold one or the amanah');
 assert.ok(/الأمانات ليست ملكاً للمتجر فلا تدخل/.test(s.text()));assert.ok(!/بلا سعر لا تُحتسب/.test(s.text()),'every carat priced: no warning');
 // 2) عيار بلا سعر: لا يدخل القيمة (القرار 1)، والقديمة تضيف مصنعيته
 s.w.__off=true;s.put(x=>{x.prices={...x.prices,22:0}});
 assert.ok(await until(()=>/1 قطعة بعيارات بلا سعر لا تُحتسب قيمتها/.test(s.text())),'the warning');
 const r22=s.rows('tr_k').find(x=>/^عيار 22/.test(x[0]));assert.deepEqual(r22.slice(4),['0','0','0'],'nothing of it counts');assert.ok(/⚠/.test(r22[0]));
 o=await oldTr(s.stored());assert.notEqual(o.k.find(x=>/^عيار 22/.test(x[0]))[5],'0','the old one adds its wage (logged in CLAUDE.md)');
 assert.deepEqual(s.rows('tr_k').filter(x=>!/^عيار 22/.test(x[0])),o.k.filter(x=>!/^عيار 22/.test(x[0])),'the other rows are the same');s.w.close();
 // 3) فرع واحد
 s=await screen(seedFor(r,x=>{x.readSid=A}));assert.ok(await until(()=>s.rows('tr_k').length===4));s.w.__off=true;
 const one=s.stored().items.find(i=>i.id==='trs-ring').branch;s.put(x=>{x.items=x.items.map(i=>i.id==='trs-bar'?{...i,branch:'other'}:i);x.brSel=one});
 assert.ok(await until(()=>!s.rows('tr_k').some(x=>/^عيار 24/.test(x[0]))),'the selected branch only, as IT()');o=await oldTr(s.stored());assert.deepEqual(s.rows('tr_k'),o.k);s.w.close();
 // 4) من الرئيسية، والمحاسب، والبائع، وتنبيه الأسعار
 s=await screen(seedFor(r),false,'/app/');assert.ok(await until(()=>s.stored().readSid===A));
 const card=[...s.d.querySelectorAll('section[aria-label="أرقام اليوم"] > *')].find(c=>/الخزينة بسعر اليوم/.test(c.textContent));
 card.dispatchEvent(new s.w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));assert.ok(await until(()=>s.w.location.pathname==='/app/treasury'&&/^الخزينة/.test(s.$('h1').textContent)),'the home card opens it');s.w.close();
 s=await screen(seedFor(ac));assert.ok(await until(()=>s.stored().readSid===A&&s.rows('tr_k').length===4),'the accountant sees it');s.w.close();
 s=await screen(seedFor(se));assert.ok(/الخزينة للمالك والمحاسب/.test(s.text())&&!s.$('table'),'not the seller');s.w.close();
 s=await screen(seedFor(r,x=>{x.readSid=A;x.prices={21:121000};x.ptk={}}),true);assert.ok(/لم تُدخَل أسعار العيارات الإلزامية/.test(s.text()));s.w.close();
 // 5) «جرّب الشاشة الجديدة» في رئيسية القديمة وخزينتها (M3.4b.3)
 const old=await JSDOM.fromURL(base+'/old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,y)=>fetch(new URL(u,base+'/'),y);w.localStorage.setItem(C.KEY,seedFor(r))}});
 assert.ok(await until(()=>old.window.eval('!!D.auth&&!syncing')));const od=old.window.document;
 for(const [v,id,href] of [['home','nwh','/app/'],['tr','nwr','/app/treasury']]){
  old.window.eval(`view='${v}';render()`);assert.ok(await until(()=>od.querySelector('#'+id+' a')),'the link in the old '+v);
  assert.deepEqual([od.querySelector('#'+id+' a').getAttribute('href'),od.querySelector('#'+id+' a').textContent],[href,'جرّب الشاشة الجديدة']);
 }
 old.window.close();
 srv.close();console.log('app-treasury OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
