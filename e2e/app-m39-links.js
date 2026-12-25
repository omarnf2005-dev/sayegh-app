// M3.9.7 (خطة M3.9، القرار 10): روابط شاشات M3.9 في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: بطاقات «الإدارة»
// (مفاتيح API والاستيراد للمالك، والمراجعة بعددها للمالك والبائع، ولا شيء منها للمحاسب) وكلٌّ يفتح شاشته، وسطرا «يحتاجك الآن» في
// الرئيسية (المرفوضة والرسائل) إلى الشاشتين الجديدتين، و«الفروع» و«استيراد من Excel» في ترويسة المخزون للمالك، و«جرّب الشاشة
// الجديدة» في الشاشات الست بالقديمة (الزبائن ورسائل واتساب والفروع والمراجعة وAPI المفتوح والاستيراد) إلى الشاشة نفسها.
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الروابط',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سلمى',role:'accountant',password:'acct-pass-123'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سلمى',password:'acct-pass-123'});
 const q=await call('POST','/sync/push',{ops:[{op_id:C.uid(),type:'wa.queue',payload:{id:C.uid(),phone:'9647701112233',text:'مرحبا',kind:'custom'},t:Date.now()}]},r.token);assert.equal(q.results[0].status,'applied',JSON.stringify(q));
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(fn)C.update(s,fn);return s.getItem(C.KEY)};
 const rej=x=>{x.rej=[{t:Date.now(),type:'بيع',status:'conflict',msg:'بيعت مسبقاً: قلادة'},{t:Date.now(),type:'customer.set',status:'rejected',msg:'رقم واتساب غير صالح'}]};
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(seed,url)=>{
  const html=(await (await fetch(base+url)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+url,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const links=()=>[...d.querySelectorAll('main a')].map(a=>[a.textContent.replace(/\s+/g,' ').trim(),a.getAttribute('href')]);
  const link=t=>[...d.querySelectorAll('main a')].find(a=>a.textContent.includes(t));
  return {w,d,$,click,links,link,h1:()=>$('h1').textContent,stored:()=>JSON.parse(w.localStorage.getItem(C.KEY))}};
 const card=(s,t)=>s.links().find(l=>l[0].startsWith(t));

 // 1) بطاقات «الإدارة»
 let s=await screen(seedFor(r,rej),'/app/settings');
 assert.deepEqual([card(s,'API المفتوح')[1],card(s,'استيراد Excel')[1],card(s,'المراجعة (2)')[1]],['/app/api-keys','/app/import','/app/review'],JSON.stringify(s.links()));
 for(const [t,h] of [['API المفتوح','API المفتوح'],['استيراد Excel','استيراد البيانات من الورق/Excel'],['المراجعة','المراجعة']]){s.click(s.link(t));assert.ok(await until(()=>s.h1()===h),t+' opens '+h+': '+s.h1());s.w.history.back();assert.ok(await until(()=>s.h1()==='الإدارة'))}
 s.w.close();
 s=await screen(seedFor(sl),'/app/settings');assert.ok(card(s,'المراجعة')&&!card(s,'المراجعة (')&&!card(s,'API المفتوح')&&!card(s,'استيراد Excel'),'the seller: review only, with no count when nothing waits: '+JSON.stringify(s.links()));s.w.close();
 s=await screen(seedFor(ac),'/app/settings');assert.ok(!card(s,'المراجعة')&&!card(s,'API المفتوح')&&!card(s,'استيراد Excel'),'the accountant: none');s.w.close();
 // 2) «يحتاجك الآن» في الرئيسية
 s=await screen(seedFor(r,rej),'/app/');
 assert.ok(await until(()=>s.links().some(l=>l[0].startsWith('2 عملية رُفضت')&&l[1]==='/app/review')),'the rejected ones to the new review: '+JSON.stringify(s.links()));
 assert.ok(await until(()=>s.links().some(l=>/رسالة واتساب جاهزة/.test(l[0])&&l[1]==='/app/messages')),'the WhatsApp messages to the new screen');
 s.click(s.link('2 عملية رُفضت'));assert.ok(await until(()=>s.h1()==='المراجعة'));s.w.close();
 // 3) ترويسة المخزون
 s=await screen(seedFor(r),'/app/inventory');assert.deepEqual([s.link('الفروع').getAttribute('href'),s.link('استيراد من Excel').getAttribute('href')],['/app/branches','/app/import']);
 s.click(s.link('الفروع'));assert.ok(await until(()=>/^الفروع/.test(s.h1())));s.w.close();
 // 4) «جرّب الشاشة الجديدة» في الشاشات الست بالقديمة
 for(const [view,id,to] of [['cu','nwcu','/app/customers'],['wa','nwwa','/app/messages'],['br','nwbr','/app/branches'],['rv','nwrv','/app/review'],['api','nwap','/app/api-keys'],['imp','nwim','/app/import']]){
  const old=await JSDOM.fromURL(base+'/old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,y)=>fetch(new URL(u,base+'/'),y);w.localStorage.setItem(C.KEY,seedFor(r))}});
  assert.ok(await until(()=>old.window.eval('!!D.auth&&!syncing')));const od=old.window.document;old.window.eval(`view='${view}';render()`);
  assert.ok(await until(()=>od.querySelector('#'+id+' a')),'the link in the old '+view);
  assert.deepEqual([od.querySelector('#'+id+' a').getAttribute('href'),od.querySelector('#'+id+' a').textContent],[to,'جرّب الشاشة الجديدة'],view); // تبقى مفتوحة: إغلاقها يكسر مؤقّتات القديمة، كما في app-reports
 }
 srv.close();console.log('app-m39-links OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
