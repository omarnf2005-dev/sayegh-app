// M3.4b.1 (خطة M3.4b): الرئيسية /app/ في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: «صورة يومك» وأزرارها وروابطها،
// وشريط سعر اليوم بالغرام والمثقال ومن حدّثه، والبطاقات الأربع بأرقام home.ts (الخزينة بالدينار كاملاً، وتنبيه ما بلا سعر، وعبارة غير
// الموسومة)، و«يحتاجك الآن» بأماناته المستحقة والمتأخرة والمرفوضة وغير الموسومة وروابطها، وأن رابط غير الموسومة يفتح المخزون بشريحتها،
// و«إضافة قطعة» يفتح نموذج الإضافة، وآخر خمس فواتير، وشارة الأمانات المستحقة، وتنبيه الأسعار، والأدوار (البائع بلا الخزينة، والمحاسب بلا
// أزرار ولا روابط لا يفتحها)، وتنبيه ما قبل القراءة الأولى.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),H=require('../web/src/app/home.ts');
const {cspWatch}=require('./csp-watch.js'),CSPV=[]; // M4.1.3: CSP التطبيق (APP_CSP)، كل نافذة تُراقَب، ولا خرق في آخر الملف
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الرئيسية',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(!fn)return s.getItem(C.KEY);const o=JSON.parse(s.getItem(C.KEY));fn(o);return JSON.stringify(o)};
 const client=x=>{const s=mem();C.applyLogin(s,x);return {s,api:C.createApi((u,o)=>fetch(u,o),()=>C.load(s).auth.token,base)}};
 const O=client(r),T=(await call('GET','/state',null,r.token)).origins[0].name;
 C.enqueue(O.s,'price.set',{prices:{18:98000,21:121000,24:141000}});C.enqueue(O.s,'wage.set',{origin:T,k:21,fee:5000});
 const it=(id,name,w,k,x={})=>C.enqueue(O.s,'item.add',{item:{id,name,w,k,origin:T,stamped:true,status:'جديد',note:'',...x}});
 it('home-ring','خاتم',4,21);it('home-neck','قلادة',10.5,21);it('home-ear','حلق',3,18,{stamped:false});it('home-22','طقم 22',20,22);it('home-bra','سوار',8,21,{stamped:false});
 for(const id of ['home-s1','home-s2','home-s3','home-s4','home-s5','home-s6'])it(id,'دبلة '+id.slice(-1),2,21);
 C.enqueue(O.s,'sale',{item_ids:['home-ring'],pay:'cash',received:true});C.enqueue(O.s,'sale',{item_ids:['home-neck'],pay:'card',card_no:'1-POS',received:true});
 for(const id of ['home-s1','home-s2','home-s3'])C.enqueue(O.s,'sale',{item_ids:[id],pay:'cash',received:true});
 C.enqueue(O.s,'scrap.buy',{w:2,k:21,price:111000,received:true});
 const day=n=>ymd(Date.now()+n*864e5);
 C.enqueue(O.s,'amanah.add',{customer:'أم علي',w:18.2,k:21,due:day(0),reason:'إصلاح',name:'سوار أمانة'});
 C.enqueue(O.s,'amanah.add',{customer:'حسين كاظم',w:6.1,k:21,due:day(-2),reason:'فحص',name:'خاتم أمانة'});
 C.enqueue(O.s,'amanah.add',{customer:'زينب',w:5,k:21,due:day(5),reason:'فحص',name:'حلق أمانة'});
 let pr=await C.pushAll(O.s,O.api);assert.equal(pr.applied,22,JSON.stringify(pr));
 const Se=client(se);C.enqueue(Se.s,'sale',{item_ids:['home-s4'],pay:'cash',received:true});assert.equal((await C.pushAll(Se.s,Se.api)).applied,1);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,off=false,at='/app/')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed);w.__csp=cspWatch(w,base,CSPV,{google:true})}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);w.__csp.scan();
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the link is there');await wait(60);click(el)};
  const leaves=el=>{const tw=d.createTreeWalker(el,4),out=[];while(tw.nextNode()){const t=tw.currentNode.textContent.trim();if(t)out.push(t)}return out};
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const sec=l=>d.querySelector(`section[aria-label="${l}"]`),link=(t,root=d.querySelector('main'))=>[...root.querySelectorAll('a')].find(a=>a.textContent.trim()===t);
  const trCard=()=>[...d.querySelectorAll('section[aria-label="أرقام اليوم"] > *')].find(c=>/الخزينة بسعر اليوم/.test(c.textContent))||null;
  const needs=()=>[...d.querySelectorAll('section[aria-labelledby=hm_n] li')].map(l=>[...l.querySelectorAll('span')].map(x=>x.textContent).concat(l.querySelector('a')?l.querySelector('a').getAttribute('href'):null));
  return {w,d,$,click,press,leaves,stored,sec,link,needs,trCard,text:()=>$('main').textContent}};

 // 1) المالك: العنوان والأزرار وشريط السعر
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A&&s.stored().am.length===3&&s.stored().invS.length===7),'read');
 assert.equal(s.$('h1').textContent,'صورة يومك');assert.ok(/\d{4}/.test(s.$('h1').nextElementSibling.textContent)&&/[ء-ي]/.test(s.$('h1').nextElementSibling.textContent),'today’s date, in Arabic');
 assert.deepEqual(['استبدال','إضافة قطعة','استلام أمانة','+ بيع جديد'].map(t=>s.link(t).getAttribute('href')),['/app/exchange','/app/inventory?add=1','/app/amanat?add=1','/app/sale']);
 const k=n=>[...s.d.querySelector(`[data-k="${n}"]`).children].map(c=>c.textContent);
 assert.deepEqual(k(21),['عيار 21',fm(121000),'مثقال '+fm(605000)]);assert.deepEqual(k(22),['عيار 22','—','لا سعر']);assert.deepEqual(k(24),['عيار 24',fm(141000),'مثقال '+fm(705000)]);
 assert.ok(/حدّثه أحمد \d\d:\d\d/.test(s.sec('سعر اليوم').textContent)&&s.link('تحديث السعر',s.sec('سعر اليوم')).getAttribute('href')==='/app/prices','who updated it, and the link');
 assert.equal(s.d.querySelector('main [role=alert]'),null,'the prices are set today: no alert');
 // 2) البطاقات بأرقام home.ts
 const st=s.stored(),sa=H.salesToday(st),tr=H.treasury(st),cards=[...s.sec('أرقام اليوم').children].map(c=>c.textContent).join(' | ');
 assert.deepEqual([sa.n,sa.card],[6,1],'six sales today, the seller’s too (the scrap is not one), one by card');
 assert.ok(cards.includes('مبيعات اليوم'+fm(sa.total)+' د.ع'+sa.n+' فاتورة · 1 بالبطاقة'),cards);
 assert.equal([...s.sec('أرقام اليوم').children].find(c=>/مبيعات اليوم/.test(c.textContent)).getAttribute('href'),'/app/reports','today\'s sales open the reports (M3.7.4)');
 assert.ok(cards.includes('الخزينة بسعر اليوم'+fm(tr.total)+' د.ع37 غ · 7.4 مثقال')&&tr.missing===1&&cards.includes('⚠ قطع بعيارات بلا سعر لا تُحتسب قيمتها'),'the treasury in whole dinars, and the warning: '+cards);
 assert.ok(!/مليون/.test(cards),'never rounded to millions (decision 2)');
 assert.ok(cards.includes('أمانات مستحقة اليوم2 ⚠من أصل 3 أمانة')&&cards.includes('قطع غير موسومة2 ⚠يجب وسمها قبل عرضها للبيع'),cards);
 assert.equal(s.trCard().getAttribute('href'),'/app/treasury','the treasury card opens the treasury (M3.4b.2)');
 // 3) يحتاجك الآن، وشارة الأمانات
 let nd=s.needs();assert.deepEqual(nd,[['أمانة حسين كاظم · خاتم أمانة 6.1 غ','متأخرة يومين','/app/amanat'],['أمانة أم علي · سوار أمانة 18.2 غ','مستحقة اليوم','/app/amanat'],['قطعتان بانتظار الوسم','عرض','/app/inventory?f=unstamped'],['2 تذكير أمانة مقترح','فتح','/app/messages']],'the lines, oldest due first, then the owner’s reminders');
 assert.ok(/يحتاجك الآن · \d/.test(s.$('#hm_n').textContent));
 assert.equal(s.d.querySelector('nav[aria-label="الأقسام"] [aria-current=page]').textContent,'الرئيسية','the home section');
 assert.equal([...s.d.querySelectorAll('nav[aria-label="الأقسام"] a')].find(a=>/^الأمانات/.test(a.textContent)).textContent,'الأمانات2','the amanat badge: two due');
 s.w.__off=true;{const x=s.stored();x.rej=[{t:1,type:'بيع',msg:'مرفوض'}];x.outbox.push({op_id:'loc-card-1',type:'sale',payload:{},t:Date.now()+1000,sid:A});x.invL.unshift({op_id:'loc-card-1',no:null,type:'sale',t:Date.now()+1000,by:'أحمد',lines:[{item:{name:'محبس',w:7.3,k:21}}],total:1021500,pay:'card'});s.w.localStorage.setItem(C.KEY,JSON.stringify(x));s.w.dispatchEvent(new s.w.Event('dhahab:store'))}
 assert.ok(await until(()=>s.needs().some(n=>n[0]==='1 عملية رُفضت أو تعارضت عند المزامنة'&&n[1]==='مراجعة'&&n[2]==='/app/review')),'the rejected one');
 // 4) آخر الفواتير
 const rows=[...s.d.querySelectorAll('section[aria-labelledby=hm_i] tbody tr')];assert.equal(rows.length,5,'the latest five');
 assert.deepEqual(rows.map(t=>t.dataset.op),H.recentInvoices(s.stored()).map(v=>v.op_id),'newest first');
 assert.deepEqual([...rows[0].children].map(c=>c.textContent).filter((x,i)=>i!==1),['⏳ بانتظار الترقيم','محبس 7.3 غ',fm(1021500),'بطاقة'],'a local one, first, by card');
 assert.ok(rows.some(t=>/شراء كسر/.test(t.textContent)),'the scrap purchase is one of them');assert.ok(rows.every(t=>['نقدي','بطاقة'].includes(t.lastElementChild.textContent)));assert.equal(s.link('كل الفواتير').getAttribute('href'),'/app/invoices');
 // 5) رابط غير الموسومة يفتح المخزون بشريحتها، و«إضافة قطعة» يفتح النموذج
 await s.press(s.needs().length&&[...s.d.querySelectorAll('section[aria-labelledby=hm_n] a')].find(a=>/بانتظار الوسم/.test(a.textContent)));
 assert.ok(await until(()=>s.w.location.pathname==='/app/inventory'&&s.$('h1').textContent==='المخزون'));
 assert.ok(await until(()=>[...s.d.querySelectorAll('[role=group] button')].find(b=>/^غير موسومة/.test(b.textContent))?.getAttribute('aria-pressed')==='true'),'the unstamped chip is on');
 assert.deepEqual([...s.d.querySelectorAll('tbody tr')].map(t=>t.dataset.id).sort(),['home-bra','home-ear']);s.w.close();
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A));await s.press(s.link('إضافة قطعة'));assert.ok(await until(()=>s.w.location.pathname==='/app/inventory'&&s.$('#ai_f')),'the add form');s.w.close();
 // «استلام أمانة» يفتح الأمانات بنموذجها ظاهراً على الهاتف، وبطاقة الأمانات إليها (M3.5.4)
 s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid===A));
 assert.equal([...s.sec('أرقام اليوم').children].find(c=>/أمانات مستحقة/.test(c.textContent)).getAttribute('href'),'/app/amanat','the amanat card');
 await s.press(s.link('استلام أمانة'));assert.ok(await until(()=>s.w.location.pathname==='/app/amanat'&&s.$('#am_f')&&!s.$('#am_f').className.split(' ').includes('hidden')),'the amanat form, open');s.w.close();
 // 6) البائع: بلا الخزينة، ومبيعاته فواتيره
 s=await screen(seedFor(se));assert.ok(await until(()=>s.stored().readSid===A&&s.stored().invS.length===1));
 assert.equal(s.trCard(),null,'no treasury for a seller');const sc=[...s.sec('أرقام اليوم').children].map(c=>c.textContent).join(' | ');
 assert.equal([...s.sec('أرقام اليوم').children].find(c=>/مبيعات اليوم/.test(c.textContent)).getAttribute('href'),'/app/invoices','the seller\'s own invoices');assert.ok(sc.includes('مبيعات اليوم (فواتيرك)'+fm(H.salesToday(s.stored()).total)+' د.ع1 فاتورة')&&H.salesToday(s.stored()).n===1,sc);assert.ok(s.link('+ بيع جديد'));assert.equal(s.link('تحديث السعر'),undefined,'only the owner updates prices');
 assert.ok(!s.needs().some(n=>n[2]==='/app/messages'),'WhatsApp is the owner’s');s.w.close();
 // 6ب) H4: عمليات مستخدم آخر على الجهاز: سطر بعددها بلا رابط، ولا تُرسل بجلسة البائع
 {const oid=JSON.parse(Buffer.from(r.token.split('.')[1],'base64url').toString()).sub;
  s=await screen(seedFor(se,x=>{x.readSid=A;x.outbox=[{op_id:'other-u-1',type:'price.set',payload:{prices:{18:1,21:2,24:3}},t:Date.now(),sid:A,uid:oid}]}));
  assert.ok(await until(()=>s.needs().some(n=>n[0]==='عمليات لمستخدم آخر على هذا الجهاز تنتظر دخوله لتُرسل: 1'&&n[2]===null)),'the other user’s waiting operations, with no link');
  await wait(300);assert.deepEqual(s.stored().outbox.map(o=>o.op_id),['other-u-1'],'still on the device');assert.equal(s.stored().rej.length,0,'and not refused');s.w.close();}
 // 7) المحاسب: بلا أزرار، ولا رابط لما لا يفتحه
 s=await screen(seedFor(ac));assert.ok(await until(()=>s.stored().readSid===A&&s.stored().am.length===3));
 for(const t of ['استبدال','إضافة قطعة','استلام أمانة','+ بيع جديد'])assert.equal(s.link(t),undefined,'no '+t);
 assert.ok(s.trCard(),'the accountant sees the treasury');
 assert.deepEqual(s.needs().filter(n=>/^أمانة/.test(n[0])).map(n=>n[2]),['/app/amanat','/app/amanat'],'the amanat screen, which the accountant reads (M3.5.4)');
 assert.equal([...s.sec('أرقام اليوم').children].find(c=>/أمانات مستحقة/.test(c.textContent)).getAttribute('href'),'/app/amanat','the amanat card too');s.w.close();
 // 8) تنبيه الأسعار، وما قبل القراءة
 s=await screen(seedFor(r,x=>{x.readSid=A;x.prices={21:121000};x.ptk={}}),true);assert.ok(/لم تُدخَل أسعار العيارات الإلزامية/.test(s.$('main [role=alert]').textContent)&&s.link('أدخلها الآن').getAttribute('href')==='/app/prices');s.w.close();
 s=await screen(seedFor(se,x=>{x.readSid=A;x.prices={18:1,21:1,24:1};x.ptk={18:1,21:1,24:1}}),true);assert.ok(/سعر اليوم لم يُحدَّث/.test(s.text())&&!s.link('حدّثه'),'stale, and the seller has no link');s.w.close();
 s=await screen(seedFor(se,x=>{x.readSid=A;x.prices={21:121000};x.ptk={}}),true);assert.ok(/لم تُدخَل أسعار العيارات الإلزامية.*اطلب من المالك إدخالها/.test(s.$('main [role=alert]').textContent)&&!s.link('أدخلها الآن'),'the seller asks the owner');s.w.close();
 s=await screen(seedFor(r,x=>{x.readSid=A;x.st={...x.st,mithqal_g:4.25};x.prices={18:98000,21:121000,24:141000}}),true);assert.ok(await until(()=>s.d.querySelector('[data-k="21"]').lastElementChild.textContent==='مثقال '+fm(121000*4.25)),'the store’s mithqal');s.w.close();
 s=await screen(seedFor(r),true);assert.ok(/لم تُقرأ بيانات المتجر على هذا الجهاز بعد/.test(s.text()));s.w.close();
 assert.deepEqual(CSPV,[],'CSP: '+CSPV.join(' | '));
 srv.close();console.log('app-home OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
