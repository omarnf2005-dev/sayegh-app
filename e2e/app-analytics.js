// M3.7b.1 (خطة M3.7b): شاشة «التحليلات» /app/analytics في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: القراءة عند
// الفتح إلى an المشترك ثم لا قراءة قبل 60 ثانية، و«آخر قراءة من الخادم»، وقراءة حقيقية من golden (compute على البيانات الكاملة، بمناشئ
// المتجر) بالبطاقات وجدول الدوران والأشرطة والمقارنة السنوية والتركّز والاستبدال؛ والتقرير الأسبوعي بلا رقم ثم برقم المدير، wa.queue ثم
// wa.mark ورابط واتساب ثم الخادم، و«نسخ النص»؛ و«التنبؤ والشراء» بالاقتراحات والمورد الأفضل، و«موافقة» بنموذج أمر الشراء نفسه بافتراضيات
// sugPO ورفض poProblem بموضعه ثم po.create وrec.feedback في الخادم، و«رفض»؛ ودون اتصال آخر قراءة مع تنبيه؛ وفرعاً آخر بلا قراءته؛ وخطأ
// القراءة؛ و?tab=؛ والطباعة؛ والمحاسب بلا كتابة وبتبويباته الثلاثة، والبائع بلا شاشة ولا قراءة.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),AN=require('../web/src/app/analytics.ts'),FM=require('../web/src/app/format.ts'),I=require('../web/src/app/items.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
// L16: a width as the DOM writes it back (jsdom 31 keeps six significant digits, as browsers round too)
const css=(s,w)=>{const i=s.d.createElement('i');i.style.width=w;return i.style.width};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات التحليلات',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سارة',role:'accountant',password:'acct-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سارة',password:'acct-pass-1'});
 const seedFor=(x,over={})=>{const s=mem();C.applyLogin(s,x);if(Object.keys(over).length)C.update(s,y=>Object.assign(y,over));return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const orgs=(await call('GET','/state',null,r.token)).origins.filter(o=>o.active).map(o=>o.name);
 const sp1=C.uid(),sp2=C.uid();
 C.enqueue(ns,'supplier.set',{id:sp1,name:'مورد دبي',phone:'',notes:''});C.enqueue(ns,'supplier.set',{id:sp2,name:'مورد إسطنبول',phone:'',notes:''});
 const pr=await C.pushAll(ns,napi);assert.equal(pr.rejected.length,0,JSON.stringify(pr));
 // a real read: compute() on golden's full dataset, with the store's own origins in place of the dataset's
 const golden=JSON.parse(fs.readFileSync(path.join(__dirname,'../golden/fixtures/analytics.json'),'utf8')).cases.find(c=>c.id==='compute/full').output.value;
 const an=JSON.parse(JSON.stringify(golden).split('التركي').join(orgs[2]).split('السعودي').join(orgs[0]).split('الإماراتي').join(orgs[1]));
 an.dead=Array.from({length:10},(_,i)=>({...golden.dead[0],id:'d'+i,name:'قطعة راكدة '+i}));
 const need=AN.needs(an);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,at='/app/analytics',off=false,lang=null)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__anFail=false;w.__calls=[];w.__printed=0;w.__opened=[];w.__copied=[];w.print=()=>{w.__printed++};w.open=(u)=>{w.__opened.push(u);return null};
   Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async t=>{w.__copied.push(t)}}});
   w.fetch=(u,o)=>{w.__calls.push(String(u));if(w.__off)return Promise.reject(new TypeError('offline'));
    if(w.__anFail&&String(u).includes('/analytics'))return Promise.resolve(new Response(JSON.stringify({error:'X',message:'خطأ تجريبي'}),{status:500,headers:{'content-type':'application/json'}}));
    return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed);if(lang)w.localStorage.setItem('dhahab_lang',lang)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const tabs=()=>[...d.querySelectorAll('[role=tablist] > *')].map(x=>[x.textContent,x.getAttribute('aria-selected'),x.getAttribute('href')]);
  const rows=label=>[...d.querySelectorAll(`table[aria-label="${label}"] tbody tr`)].map(tr=>[...tr.children].map(c=>c.textContent));
  const anCalls=()=>w.__calls.filter(u=>u.includes('/analytics'));
  return {w,d,$,set,click,press,btn,stored,tabs,rows,anCalls,text:()=>$('main').textContent}};
 const money=n=>FM.f(n)+' د.ع';

 // 1) owner, nothing read: «جارٍ حساب التحليلات…», then the server's read into an, then no read again within 60 seconds
 let s=await screen(seedFor(r));
 assert.equal(s.$('h1').textContent,'التحليلات');
 assert.ok(await until(()=>s.stored().an&&s.stored().an_b===''&&/آخر قراءة من الخادم \d\d\/\d\d\/\d{4} \d\d:\d\d/.test(s.text())),'the server\'s read');
 assert.equal(s.anCalls().length,1);assert.ok(s.anCalls()[0].endsWith('/analytics'),'no branch');
 assert.equal(s.stored()._e_an,'');assert.ok(Math.abs(s.stored()._t_an-Date.now())<10000);
 assert.deepEqual(s.tabs(),[['لوحة التحليلات','true',null],['التنبؤ والشراء','false',null],['ماذا لو','false',null],['الرسوم','false',null],['الشذوذ والتوصيات','false',null],['المساعد','false',null]],'the owner\'s six');
 assert.equal(s.d.querySelector('[aria-current=page]').textContent,'التحليلات','the analytics section (M3.7b.4)');
 await s.press(s.btn('تحديث'));assert.ok(await until(()=>s.anCalls().length===2),'«تحديث» reads again');
 s.w.close();

 // 2) a real read on the device: the cards, the weekly report, turnover, bars, year on year, concentration, exchange
 const seeded=over=>seedFor(r,{an,an_b:'',_t_an:Date.now(),...over});
 s=await screen(seeded());
 assert.ok(await until(()=>s.$('#an_wkt')),'shown');await wait(300);
 assert.equal(s.anCalls().length,0,'read under 60 seconds ago: not read again');
 const c=AN.cards(an),boxes=[...s.d.querySelectorAll('section[aria-label=المجاميع] > div')].map(x=>[...x.children].map(y=>y.textContent));
 assert.deepEqual(boxes,[['آخر شهر مسجَّل',money(c.last.total),c.last.m+' · '+I.g(c.last.grams)+' غ'],['مخزون ميت (+180 يوم)',money(c.dead),c.deadN+' قطعة'],['أصناف تحتاج شراءً الآن',String(c.trig),c.red+' على وشك النفاد'],['تنبيهات شذوذ',String(c.anomalies),'']]);
 assert.equal(s.$('#an_wkt').textContent,an.weekly.text.split('\n').map(l=>l.trim()).filter(Boolean).map(l=>l.replace(/^\*(.+)\*$/,'$1').replace(/^• /,'')).join(''),'the weekly text as the server wrote it, formatted (U3)');
 assert.ok(!s.$('#an_wkt').textContent.includes('*')&&s.$('#an_wkt').querySelector('h3')&&s.$('#an_wkt').querySelector('ul li'),'headings and lists, no asterisks (U3)');
 assert.deepEqual(s.rows('دوران المخزون'),an.turnover.map(t=>[t.origin+' ع'+t.k,String(t.sold_g),String(t.stock_g),t.turnover===null?'—':t.turnover+'×',t.cover_days===null?'—':String(t.cover_days),AN.levelOf(t.level)[0],money(t.stock_value)]),'turnover row for row');
 const red=[...s.d.querySelectorAll('table[aria-label="دوران المخزون"] tbody tr')].find(tr=>tr.children[5].textContent==='نفاد قريب');assert.ok(red.children[5].firstChild.className.includes('text-bad'),'red: bad');
 const bars=id=>[...s.d.querySelectorAll(`#${id} ~ ul li`)].filter(li=>li.querySelector('i')).map(li=>[li.children[0].textContent,li.querySelector('i').style.width,li.lastChild.textContent]);
 const mA=AN.maxOf(an.aging.map(x=>x.value));
 assert.deepEqual(bars('an_ag'),an.aging.map(x=>[x.label+' يوم',css(s,AN.barPct(x.value,mA)+'%'),`${x.count} قطعة · ${I.g(x.grams)}غ · ${FM.f(x.value)}`]),'aging, the same widths');
 assert.equal(s.d.querySelectorAll('#an_dead li').length,Math.min(8,an.dead.length));
 const ms=AN.months(an),mM=AN.maxOf(ms.map(x=>x.total));
 assert.deepEqual(bars('an_ms'),ms.map(x=>[x.m,css(s,AN.barPct(x.total,mM)+'%'),FM.f(x.total)+(x.occ.length?' · '+x.occ.join('، '):'')]),'14 months');
 assert.deepEqual(s.rows('المقارنة السنوية'),AN.yoyRows(an).map(x=>[x.m,FM.f(x.total),FM.f(x.prev_total),I.g(x.change)+'%']));
 assert.deepEqual(s.rows('هامش الربح').map(x=>x[0]),an.margins.map(x=>x.origin));
 assert.ok(s.text().includes(an.season_tip));
 assert.ok(s.text().includes(`نسبة المبيعات المرتبطة باستبدال: ${an.exchange.share_pct}%`));
 assert.equal(s.rows('الاستبدالات').length,Math.min(10,an.exchange.rows.length));
 for(const x of an.concentration.alerts)assert.ok(s.text().includes(x),'the concentration alert');
 assert.equal(s.$('#an_cc').nextElementSibling.textContent,'الحد '+an.concentration.threshold+'%');
 assert.ok(!s.$('#an_br'),'one branch: no branch choice');
 // print: the store and the tab in the print area, the buttons out of it
 await s.press(s.btn('طباعة'));assert.equal(s.w.__printed,1);
 assert.ok(s.$('.print-area').textContent.startsWith('مجوهرات التحليلات · لوحة التحليلات'),'the print header');
 assert.ok(s.btn('تحديث').closest('.no-print')&&s.btn('إرسال إلى واتساب المدير').closest('.no-print'),'no buttons in the print');

 // 2b) «ماذا لو»: an estimate, said so; the three scenarios as whatIf(), fractions in the assumptions; nothing written
 await s.press(s.btn('ماذا لو'));assert.ok(await until(()=>s.$('#wi_r')),'what if');assert.equal(s.w.location.search,'?tab=wi');
 assert.equal(s.$('#wi_note').textContent,AN.WI_NOTE);assert.ok(!s.$('#wi_note').hidden&&!s.$('#wi_note').closest('[hidden]'),'shown');assert.ok(/تقدير/.test(s.$('#wi_note').textContent)&&/لا يُكتب/.test(s.$('#wi_note').textContent),'it says it is an estimate and nothing is saved');
 const wiRows=()=>[...s.$('#wi_r').children].map(x=>x.textContent);
 const cmp=(t,[a,b])=>`${t}${money(a)} ← ${money(b)} (${I.g(AN.change(a,b))}%)`;
 let x=AN.whatIf(an,'wage',10,-0.5,'');assert.deepEqual(wiRows(),[cmp('الإيراد المتوقع (30 يوماً)',x.rev),cmp('الربح المتوقع (30 يوماً)',x.profit)],'the defaults: 10% at −0.5');
 s.set('#wi_p','-12.5');s.set('#wi_e','-1.25');x=AN.whatIf(an,'wage',-12.5,-1.25,'');
 assert.ok(await until(()=>wiRows()[0]===cmp('الإيراد المتوقع (30 يوماً)',x.rev)),'a fraction kept');
 assert.ok(s.$('#wi_r b').className.includes(x.rev[1]>=x.rev[0]?'text-ok':'text-bad'));
 s.set('#wi_p','0');assert.ok(await until(()=>wiRows()[0]===cmp('الإيراد المتوقع (30 يوماً)',AN.whatIf(an,'wage',0,-1.25,'').rev)));assert.ok(s.$('#wi_r b').className.includes('text-ok'),'no change: not worse');
 s.set('#wi_sc','scrap');assert.ok(await until(()=>!s.$('#wi_e')&&s.$('label[for=wi_p]').textContent==='نسبة خفض السعر %'));
 s.set('#wi_p','7.5');x=AN.whatIf(an,'scrap',7.5,0,'');
 assert.ok(await until(()=>wiRows().at(-1)==='الأثر الصافي'+money(x.net)&&wiRows()[1]==='الوفر من خفض السعر 7.5%+'+money(x.save)),'scrap');
 s.set('#wi_sc','stop');assert.ok(await until(()=>s.$('#wi_o')&&!s.$('#wi_p')));
 const org=AN.originsOf(an)[1];s.set('#wi_o',org);x=AN.whatIf(an,'stop',0,0,org);
 assert.ok(await until(()=>wiRows()[0]==='أصناف '+org+x.n&&wiRows()[1]==='إيراد ضائع خلال 30 يوماً (نفاد المخزون)−'+money(x.lostRev)),'stop');
 s.set('#wi_sc','wage');s.set('#wi_p','x');assert.ok(await until(()=>wiRows()[0]===cmp('الإيراد المتوقع (30 يوماً)',AN.whatIf(an,'wage',0,-1.25,'').rev)),'not a number: 0, as +v||0');
 assert.equal(s.stored().outbox.length,0,'nothing written');
 // 2c) «الرسوم»: the three charts in SVG with the design's colours only, their text alternatives, the filters, PNG
 await s.press(s.btn('الرسوم'));assert.ok(await until(()=>s.$('#svg_heat')),'the charts');
 const hh=AN.heat(an);
 assert.deepEqual([...s.d.querySelectorAll('#svg_heat rect')].map(r=>[r.getAttribute('opacity'),r.querySelector('title').textContent]),hh.cats.flatMap(c=>hh.months.map(m=>[String(hh.opacity(hh.value(m,c))),`${m.m} · ${c} · ${hh.value(m,c)} غ`])),'the heat cells as V.vz');
 assert.equal(s.$('#svg_heat').getAttribute('aria-labelledby'),'vz_ht');assert.equal(s.$('#svg_heat').getAttribute('role'),'img');
 const fills=[...s.d.querySelectorAll('svg rect, svg text')].map(e=>e.getAttribute('fill'));assert.ok(fills.every(c=>/^var\(--color-(gold|chart|ink|bad|ok|muted)\)$/.test(c)),'the design\'s colours only: '+[...new Set(fills)]);
 assert.deepEqual(s.rows('بديل الخريطة الحرارية').map(r=>r[0]),hh.cats.map(AN.catName),'a text alternative');
 const fl=AN.flow(an);assert.deepEqual([...s.d.querySelectorAll('#svg_wf rect')].map(r=>r.getAttribute('fill')),['var(--color-chart)','var(--color-bad)','var(--color-ok)']);
 assert.deepEqual([...s.d.querySelectorAll('#svg_wf text')].filter((_,i)=>i%2).map(t=>t.textContent),[fl.revenue,fl.cost,fl.profit].map(v=>FM.f(Math.abs(v))));
 assert.deepEqual(s.rows('بديل مخطط الشلال'),[['الإيراد',money(fl.revenue)],['التكلفة',money(fl.cost)],['منها مصنعية',money(fl.wage)],['الربح',money(fl.profit)]]);
 const yy=AN.yoyRows(an),my=AN.maxOf(yy.flatMap(y=>[y.total,y.prev_total]));
 assert.deepEqual([...s.d.querySelectorAll('#svg_yoy rect')].map(r=>r.getAttribute('height')),yy.flatMap(y=>[String(y.prev_total/my*90),String(y.total/my*90)]),'last year, this year');
 assert.equal(s.rows('بديل المقارنة السنوية').length,yy.length);
 s.set('#vz_o',orgs[0]);const ho=AN.heat(an,orgs[0],'');assert.ok(await until(()=>s.d.querySelectorAll('#svg_heat rect').length===ho.cats.length*ho.months.length&&ho.cats.length<hh.cats.length),'the origin filter');
 s.set('#vz_k','21');const hk=AN.heat(an,orgs[0],'21');assert.ok(await until(()=>s.d.querySelectorAll('#svg_heat rect').length===hk.cats.length*hk.months.length),'and the carat');
 s.w.__img=[];s.w.Image=class{set src(v){s.w.__img.push(v)}};
 await s.press(s.btn('تصدير صورة PNG'));assert.ok(await until(()=>s.w.__img.length===1));
 const svgSrc=decodeURIComponent(s.w.__img[0].replace('data:image/svg+xml;charset=utf-8,',''));
 assert.ok(svgSrc.startsWith('<svg')&&!svgSrc.includes('var(--'),'the colours resolved for the picture');
 await s.press(s.btn('التنبؤ والشراء'));assert.ok(await until(()=>s.$('#fc_sg')));await s.press(s.btn('لوحة التحليلات'));assert.ok(await until(()=>s.$('#an_wkt')));

 // 2d) «الشذوذ والتوصيات»: the anomalies by type, the recommendations; «رفض» and «قبول» (rec.feedback), «قبول» opens the forecast
 s.w.close();s=await screen(seeded(),'/app/analytics?tab=ao',true);assert.ok(await until(()=>s.$('#ao_list')),'anomalies');
 const axs=AN.anomalies(an);
 assert.deepEqual([...s.d.querySelectorAll('#ao_list li')].map(li=>[li.querySelector('span').textContent,li.querySelector('b').textContent,li.querySelector('div > div').textContent,li.lastChild.textContent]),axs.map(x=>[AN.anomalyOf(x.type)[0],x.title,x.detail,FM.dt(x.t)]),'as V.ao');
 assert.ok([...s.d.querySelectorAll('#ao_list li')].every((li,i)=>li.querySelector('span').className.includes({bad:'text-bad',warn:'text-warn','':'text-muted'}[AN.anomalyOf(axs[i].type)[1]])),'the tone by type');
 assert.deepEqual([...s.d.querySelectorAll('#ao_recs li')].map(li=>[li.dataset.rec,li.querySelector('b').textContent,li.querySelector('span').textContent,li.querySelector('div > div').textContent]),an.recs.map(r=>[r.cat,r.origin+' عيار '+r.k,'درجة '+r.score,r.reason+' · توقع '+r.forecast_g+' غ']));
 await s.press(s.btn('رفض',s.$(`li[data-rec="${an.recs[0].cat}"]`)));assert.ok(await until(()=>s.$('#ao_msg')?.textContent==='سُجّل الرفض — ستنخفض درجته'));
 await s.press(s.btn('قبول',s.$(`li[data-rec="${an.recs[1].cat}"]`)));assert.ok(await until(()=>s.$('#fc_sg')&&s.w.location.search==='?tab=fc'),'«قبول» opens the forecast');
 assert.deepEqual(s.stored().outbox.map(o=>[o.type,o.payload]),[['rec.feedback',{cat:an.recs[0].cat,accepted:false}],['rec.feedback',{cat:an.recs[1].cat,accepted:true}]]);
 assert.deepEqual(s.stored().auL.slice(0,2).map(x=>x.det),['تغذية راجعة','تغذية راجعة']);
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>!s.stored().outbox.length),'sent');
 s.w.close();
 // 2e) «المساعد»: the greeting, a question trimmed to the server and its answer, nothing sent for an empty one, offline as aiAsk
 s=await screen(seedFor(r),'/app/analytics?tab=ai');assert.ok(await until(()=>s.$('#ai_l')),'the assistant');
 assert.equal(s.$('#ai_l li').textContent,'المساعد:'+AN.AI_HELLO);
 const direct=(await call('POST','/assistant',{q:'كم أمانة مفتوحة؟'},r.token)).text;assert.ok(direct.length>0);
 const asked=()=>s.w.__calls.filter(u=>u.includes('/assistant')).length;
 s.set('#ai_q','   ');await s.press(s.btn('اسأل'));await wait(200);assert.equal(asked(),0,'an empty question is not sent');
 s.set('#ai_q','  كم أمانة مفتوحة؟ ');await s.press(s.btn('اسأل'));
 assert.ok(await until(()=>s.d.querySelectorAll('#ai_l li').length===3),'the question and the answer');
 assert.deepEqual([...s.d.querySelectorAll('#ai_l li')].slice(1).map(li=>li.textContent),['أنت:كم أمانة مفتوحة؟','المساعد:'+direct],'the server\'s own words');
 assert.equal(s.$('#ai_q').value,'','the field emptied');assert.equal(s.$('#ai_q').getAttribute('maxlength'),'299','under the server\'s 300');
 s.w.__off=true;s.set('#ai_q','كم بعت اليوم؟');await s.press(s.btn('اسأل'));
 assert.ok(await until(()=>s.d.querySelectorAll('#ai_l li').length===5&&s.d.querySelectorAll('#ai_l li')[4].textContent==='المساعد:يتطلب اتصالاً بالإنترنت'),'offline');
 assert.equal(s.stored().outbox.length,0,'nothing written');
 s.w.close();
 // L.12.20: the Kurdish screen: Kurdish examples, and a question with no language («21») sent with lang ckb gets the Kurdish answer
 s=await screen(seedFor(r),'/app/analytics?tab=ai',false,'ckb');assert.ok(await until(()=>s.$('#ai_l')),'the Kurdish assistant');
 assert.ok(s.$('#ai_l li').textContent.startsWith('یاریدەدەر:دەربارەی فرۆشگاکەت پرسیارم لێ بکە: «چەندم'),s.$('#ai_l li').textContent);
 const kuDirect=(await call('POST','/assistant',{q:'21',lang:'ckb'},r.token)).text,arDirect=(await call('POST','/assistant',{q:'21'},r.token)).text;
 assert.ok(/[ەڕڵێۆ]/.test(kuDirect)&&kuDirect!==arDirect,kuDirect);
 s.set('#ai_q','21');await s.press(s.btn('بپرسە'));
 assert.ok(await until(()=>s.d.querySelectorAll('#ai_l li').length===3),'asked');
 assert.equal(s.d.querySelectorAll('#ai_l li')[2].textContent,'یاریدەدەر:'+kuDirect,'the Kurdish answer');
 s.w.close();
 // L.12.21: the Kurdish screen asks for the analytics with lang=ckb and shows the server's sentences in Kurdish
 s=await screen(seedFor(r),'/app/analytics',false,'ckb');assert.ok(await until(()=>s.$('#an_wkt')&&s.$('#an_wkt').textContent.startsWith('📊 ڕاپۆرتی')),'the weekly report: '+(s.$('#an_wkt')?.textContent||'').slice(0,60));
 assert.ok(s.w.__calls.some(u=>u.includes('/analytics')&&u.includes('lang=ckb')),'asked in Kurdish: '+s.w.__calls.join(' '));
 assert.ok(s.$('#an_wkt').textContent.startsWith('📊 ڕاپۆرتی هەفتانەی کڕین — '),s.$('#an_wkt').textContent.slice(0,60));
 s.w.close();s=await screen(seeded());assert.ok(await until(()=>s.$('#an_wkt')));

 // 3) the weekly report: no number, then the manager's number; wa.queue then wa.mark, the link, the server
 assert.ok(s.text().includes('اضبط رقم المدير من إعدادات المتجر'));assert.equal(s.d.querySelector('a[href="/app/store-settings"]').textContent,'إعدادات المتجر');
 await s.press(s.btn('إرسال إلى واتساب المدير'));
 assert.ok(await until(()=>s.$('#an_wkm')?.textContent==='اضبط رقم واتساب المدير من الإعدادات أولاً'),'no number');
 assert.equal(s.$('#an_wkm').getAttribute('role'),'alert');assert.equal(s.stored().outbox.length,0,'nothing queued');
 await s.press(s.btn('نسخ النص'));assert.ok(await until(()=>s.w.__copied[0]===an.weekly.text&&s.$('#an_wkm').textContent==='نُسخ النص'),'copied');
 s.w.close();
 C.enqueue(ns,'settings.set',{manager_wa:'07701234567'});assert.equal((await C.pushAll(ns,napi)).rejected.length,0);
 const wa=(await call('GET','/state',null,r.token)).store.manager_wa;assert.ok(/^\d{8,15}$/.test(wa),wa);
 s=await screen(seeded());assert.ok(await until(()=>s.stored().st.manager_wa===wa&&s.text().includes('على رقم المدير '+wa)),'the number read');
 s.w.__off=true;await s.press(s.btn('إرسال إلى واتساب المدير'));
 assert.ok(await until(()=>s.$('#an_wkm')?.textContent==='فُتح واتساب والتقرير جاهز للإرسال'),'sent');
 let st=s.stored(),q=st.outbox.filter(o=>o.type.startsWith('wa.'));
 assert.deepEqual(q.map(o=>o.type),['wa.queue','wa.mark']);assert.deepEqual(q[0].payload,{id:q[1].payload.id,phone:wa,text:an.weekly.text,kind:'report'});assert.deepEqual(q[1].payload,{id:q[0].payload.id,status:'opened'});
 assert.equal(s.w.__opened[0],'https://wa.me/'+wa+'?text='+encodeURIComponent(an.weekly.text));
 assert.deepEqual(st.auL.slice(0,2).map(x=>x.det),['فُتح واتساب','تقرير أسبوعي'],'the device log as sendWeekly');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>!s.stored().outbox.length),'sent to the server');
 assert.ok(!s.stored().rej?.length,'nothing refused');

 // 4) «التنبؤ والشراء»: the suggestions, the best supplier; «موافقة» opens the order form with sugPO's defaults
 await s.press(s.btn('التنبؤ والشراء'));assert.ok(await until(()=>s.$('#fc_sg')&&s.stored().ops&&s.stored().ops.suppliers.length===2),'the suppliers read');
 assert.equal(s.w.location.search,'?tab=fc','the tab in the address');
 assert.equal(s.$('#fc_sg').textContent,`اقتراحات الشراء (${need.length})`);
 const sug=[...s.d.querySelectorAll('li[data-cat]')];assert.deepEqual(sug.map(li=>li.dataset.cat),need.map(x=>x.cat));
 assert.ok(sug[0].textContent.includes(`اطلب ${need[0].suggest_qty_g} غ`)&&sug[0].textContent.includes(need[0].critical?'حرج':'وصل نقطة الطلب'),sug[0].textContent);
 assert.ok(!s.text().includes('المورد الأفضل تكلفة'),'no actual cost yet: no best supplier');
 assert.deepEqual(s.rows('التوقع').map(x=>x[4]),an.forecast.map(x=>AN.methodOf(x.method)));
 assert.equal(s.rows('نقاط إعادة الطلب').length,an.reorder.length);
 const pick=need.find(x=>!st.prices[x.k])||need[0];
 await s.press(s.btn('موافقة',s.$(`li[data-cat="${pick.cat}"]`)));
 assert.ok(await until(()=>s.$('#sp_pot')),'the order form');
 assert.equal(s.$('#sp_pot').textContent,`أمر شراء مقترح: ${pick.origin} عيار ${pick.k} — ${pick.suggest_qty_g} غ`);
 const dr=AN.poDraft(s.stored(),pick);
 assert.deepEqual([s.$('#po_s').value,s.$('#po_c').value,s.$('#pl_o0').value,s.$('#pl_k0').value,s.$('#pl_w0').value,s.$('#pl_p0').value,s.$('#po_due').value,s.$('#po_sh').value,s.$('#po_fe').value],
  [dr.supplier_id,'IQD',pick.origin,String(pick.k),String(pick.suggest_qty_g),dr.lines[0].price,dr.due,'0','0'],'sugPO\'s defaults');
 assert.equal(dr.due,FM.ymd(Date.now()+pick.lead_days*864e5));
 // no price for the carat: refused before the queue, where it is
 if(!st.prices[pick.k]){await s.press(s.btn('إصدار الأمر'));assert.ok(await until(()=>s.$('#po_err')?.textContent==='أكمل وزن وسعر كل بند'),'no price');assert.equal(s.stored().outbox.length,0)}
 s.set('#pl_p0','118000.5');s.w.__off=true;
 await s.press(s.btn('إصدار الأمر'));
 assert.ok(await until(()=>!s.$('#sp_pot')&&s.$('#fc_msg')?.textContent==='أُصدر أمر الشراء'),'issued');
 st=s.stored();q=st.outbox;
 assert.deepEqual(q.map(o=>o.type),['po.create','rec.feedback']);
 assert.deepEqual(q[0].payload.lines,[{w:pick.suggest_qty_g,k:pick.k,origin:pick.origin,price:118000.5}],'the price not rounded');
 assert.deepEqual([q[0].payload.shipping,q[0].payload.fees,q[0].payload.fx_rate,q[1].payload],[0,0,undefined,{cat:pick.cat,accepted:true}]);
 assert.deepEqual(st.auL.slice(0,2).map(x=>x.det),['تغذية راجعة','أمر شراء مقترح'],'as sgGo');
 assert.equal(st._t_an,0,'read again after the queue');
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));
 assert.ok(await until(()=>!s.stored().outbox.length&&s.stored()._t_an>0),'sent, then the analytics read again');
 const n0=s.anCalls().length;assert.ok(n0>=1);
 const ov=await call('GET','/ops/overview',null,r.token),po=ov.pos.find(p=>p.id===q[0].payload.id);
 assert.ok(po&&po.lines[0].price===118000.5&&po.supplier_id===dr.supplier_id,'the order on the server');
 assert.ok(await until(()=>!s.$('li[data-cat]')||s.stored().an.generated!==an.generated),'the read after the order is the server\'s own');
 s.w.close();
 // «رفض»: rec.feedback, then sent
 s=await screen(seeded(),'/app/analytics?tab=fc',true);assert.ok(await until(()=>s.$(`li[data-cat="${need[0].cat}"]`)));
 await s.press(s.btn('رفض',s.$(`li[data-cat="${need[0].cat}"]`)));
 assert.ok(await until(()=>s.$('#fc_msg')?.textContent==='سُجّل الرفض لتحسين التوصيات'));
 assert.deepEqual(s.stored().outbox.map(o=>[o.type,o.payload]),[['rec.feedback',{cat:need[0].cat,accepted:false}]]);assert.equal(s.stored()._t_an,0);
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>!s.stored().outbox.length),'sent');
 s.w.close();
 // no active supplier: the old message, with a link to the suppliers
 C.enqueue(ns,'supplier.set',{id:sp1,name:'مورد دبي',phone:'',notes:'',active:false});C.enqueue(ns,'supplier.set',{id:sp2,name:'مورد إسطنبول',phone:'',notes:'',active:false});assert.equal((await C.pushAll(ns,napi)).rejected.length,0);
 s=await screen(seeded(),'/app/analytics?tab=fc');
 assert.ok(await until(()=>s.$('#fc_sg')&&s.stored().ops&&s.stored().ops.suppliers.every(x=>!x.active)),'?tab=fc opens the forecast');
 assert.equal(s.tabs()[1][1],'true');
 await s.press(s.btn('موافقة'));assert.ok(await until(()=>/^أضف مورداً أولاً من تبويب الموردون/.test(s.$('#fc_msg')?.textContent||'')));
 assert.equal(s.$('#fc_msg a').getAttribute('href'),'/app/suppliers');assert.ok(!s.$('#sp_pot'),'no form');
 s.w.close();

 // 5) offline: the last read with a warning; another branch: its read is not shown, and it is read with ?branch=; a refused read
 s=await screen(seeded({_t_an:Date.now()-61000}),'/app/analytics',true);
 assert.ok(await until(()=>s.text().includes('دون اتصال: هذه آخر قراءة، والتحديث يحتاج اتصالاً.')&&s.$('#an_wkt')),'offline: the last read');
 s.w.close();
 s=await screen(seedFor(r),'/app/analytics',true);await wait(400);
 assert.ok(s.text().includes('جارٍ حساب التحليلات… (يتطلب اتصالاً بالخادم)')&&!s.text().includes('دون اتصال: هذه آخر قراءة'),'offline with no read: no last read to warn about');
 s.w.close();
 s=await screen(seeded({brSel:'br-x'}));
 assert.ok(s.text().includes('جارٍ حساب التحليلات… (يتطلب اتصالاً بالخادم)')||s.stored().an_b==='br-x','another branch\'s read is not shown');
 assert.ok(await until(()=>s.stored().an_b==='br-x'),'read for the branch');
 assert.ok(s.anCalls()[0].endsWith('/analytics?branch=br-x'));
 s.w.close();
 s=await screen(seeded({_t_an:0}));s.w.__anFail=true;await s.press(s.btn('تحديث'));
 assert.ok(await until(()=>s.text().includes('تعذّر تحميل التحليلات: خطأ تجريبي')),'the server\'s message');
 assert.ok(s.$('#an_wkt'),'the last read still shown');
 s.w.close();

 // 6) the accountant: three tabs, no writing; the seller: no screen, no read
 s=await screen(seedFor(ac,{an,an_b:'',_t_an:Date.now()}));
 assert.ok(await until(()=>s.$('#an_wkt')));
 assert.deepEqual(s.tabs().map(x=>x[0]),['لوحة التحليلات','التنبؤ والشراء','الرسوم'],'as NAV');
 await s.press(s.btn('الرسوم'));assert.ok(await until(()=>s.$('#svg_heat')),'the accountant sees the charts');await s.press(s.btn('لوحة التحليلات'));assert.ok(await until(()=>s.$('#an_wkt')));
 assert.ok(!s.btn('إرسال إلى واتساب المدير')&&s.btn('نسخ النص'),'copy, no send');
 await s.press(s.btn('التنبؤ والشراء'));assert.ok(await until(()=>s.$('#fc_sg')));assert.ok(!s.btn('موافقة')&&!s.btn('رفض'),'no approve or reject');
 s.w.close();
 s.w.close();s=await screen(seedFor(ac,{an,an_b:'',_t_an:Date.now()}),'/app/analytics?tab=ao');assert.ok(await until(()=>s.$('#an_wkt')),'the accountant\'s ?tab=ao opens the dashboard');assert.ok(!s.$('#ao_list')&&!s.btn('قبول'));
 assert.ok([...s.d.querySelectorAll('nav[aria-label=الأقسام] a')].some(a=>a.textContent==='التحليلات'),'the accountant\'s section');
 s.w.close();
 s=await screen(seedFor(se));await wait(400);
 assert.ok(await until(()=>s.d.querySelector('nav[aria-label=الأقسام] a')));assert.ok(![...s.d.querySelectorAll('nav[aria-label=الأقسام] a')].some(a=>a.textContent==='التحليلات'),'no analytics section for the seller, as NAV');
 assert.ok(s.text().includes('التحليلات للمالك والمحاسب.'));assert.equal(s.anCalls().length,0,'the seller reads nothing');
 s.w.close();

 // the Sunday line on the owner's home: to /analytics
 assert.equal(require('../web/src/app/home.ts').needs(C.load((()=>{const m=mem();m.setItem(C.KEY,seeded());return m})()),new Date('2026-12-27T12:00:00').getTime()).find(n=>/تقرير الشراء الأسبوعي/.test(n.text)).to,'/analytics');

 // 7) two branches: the owner picks one, and it is read for it
 C.enqueue(ns,'branch.set',{id:'karrada',name:'الكرادة'});assert.equal((await C.pushAll(ns,napi)).rejected.length,0);
 s=await screen(seeded());assert.ok(await until(()=>s.$('#an_br')&&s.$('#an_br').options.length===3),'the branch choice');
 const nb=s.anCalls().length;s.set('#an_br','karrada');
 assert.ok(await until(()=>s.anCalls().length>nb&&s.anCalls().at(-1).endsWith('/analytics?branch=karrada')&&s.stored().an_b==='karrada'),'read for the branch picked here');
 s.w.close();

 srv.close();console.log('app-analytics OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
