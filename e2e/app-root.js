// M4.0.1 (docs/migration-plan.md «M4.0: PR plan»، القرارات 1 إلى 4 و7): / يخدم الواجهة الجديدة حين يوجد البناء، في jsdom على الخادم الحقيقي
// من نسخة الاختبار web/dist-e2e/. يثبت: / و/index.html صفحة الجديدة نفسها، وبلا دخول تطلب الدخول، وبالدخول تعرض الرئيسية في /، وروابط القديمة
// المحفوظة (/#am و/#fc وأخواتهما) تفتح الشاشة الجديدة المقابلة، والقسم الذي لا يراه الدور يفتح الرئيسية، و/#غير-معروف يبقى الرئيسية.
// ومنذ M4.1.2 (حذف القديمة): /old/ و/old لا شيء (404)، وبلا بناء / صفحة «لم تُبنَ الواجهة» قصيرة بلا سكربت.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port,NEW=fs.readFileSync(path.join(DIST,'index.html'),'utf8');
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الجذر',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'});
 const seed=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 // 1) الخادم: / و/index.html صفحة الجديدة نفسها بلا تخزين، و/old/ و/old لا شيء منذ M4.1.2
 for(const p of ['/','/index.html']){const x=await fetch(base+p);assert.equal(x.status,200,p);assert.equal(x.headers.get('cache-control'),'no-cache',p);assert.equal(await x.text(),NEW,p+': the new app')}
 for(const p of ['/old/','/old','/old/x','/old/admin','/core.js','/shell.html','/admin.html']){assert.equal((await fetch(base+p)).status,404,p+': the old interface is gone')}
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const vc=()=>{const {VirtualConsole}=require('jsdom'),v=new VirtualConsole(),nav=[];v.on('jsdomError',e=>{if(/navigation/i.test(e.message))nav.push(e.message);else console.error(e)});return {v,nav}};
 const page=async(at,st)=>{
  const html=(await (await fetch(base+at.replace(/#.*/,''))).text()).replace(/<script type="module" crossorigin/g,'<script defer'),c=vc();
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:c.v,beforeParse(w){
   w.fetch=(u,o)=>fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});if(st)w.localStorage.setItem(C.KEY,st)}});
  const w=dom.window,h1=()=>w.document.querySelector('h1')?.textContent;assert.ok(await until(()=>h1()),'rendered '+at);return {w,h1,nav:c.nav,close:()=>w.close()}};
 // 2) بلا دخول: / يطلب الدخول، داخل التطبيق
 let p=await page('/');assert.ok(await until(()=>p.w.location.pathname==='/app/login'&&p.h1()==='تسجيل الدخول'),'no session: the login');assert.equal(p.nav.length,0,'no reload');p.close();
 // 3) بالدخول: / الرئيسية الجديدة، والعنوان يبقى /
 p=await page('/',seed(r));assert.ok(await until(()=>p.w.document.querySelector('nav')&&/مجوهرات الجذر/.test(p.w.document.body.textContent)),'the new home');
 assert.equal(p.w.location.pathname,'/');assert.ok(!p.w.document.body.textContent.includes('الواجهة الجديدة قيد البناء'));p.close();
 // 4) روابط القديمة المحفوظة
 for(const [h,path_,search] of [['#am','/app/amanat',''],['#fc','/app/analytics','?tab=fc'],['#imp','/app/import',''],['#rv','/app/review',''],['#st','/app/store-settings',''],['#home','/app/','']]){
  p=await page('/'+h,seed(r));assert.ok(await until(()=>p.w.location.pathname===path_),h+' → '+path_+' (was '+p.w.location.pathname+')');assert.equal(p.w.location.search,search,h);assert.equal(p.w.location.hash,'',h);
  assert.equal(p.w.history.length,1,h+': replaced, not pushed');p.close();
 }
 p=await page('/#imp',seed(se));assert.ok(await until(()=>p.w.location.pathname==='/app/'),'a section the seller does not see: the home');p.close();
 p=await page('/#pos',seed(se));assert.ok(await until(()=>p.w.location.pathname==='/app/sale'),'the seller sells');p.close();
 p=await page('/#nope',seed(r));await wait(300);assert.equal(p.w.location.pathname,'/','an unknown hash stays on the home');p.close();
 p=await page('/app/inventory#am',seed(r));await wait(300);assert.equal(p.w.location.pathname,'/app/inventory','only / maps old links');p.close();
 // 5) بلا بناء: / صفحة قصيرة تقول إن الواجهة لم تُبنَ وكيف تُبنى، بلا سكربت ولا نمط، و/old/ لا شيء
 const srv2=http.createServer(createApp(db,{webDir:path.join(DIST,'no-build')}));await new Promise(r=>srv2.listen(0,r));const b2='http://localhost:'+srv2.address().port;
 for(const q of ['/','/index.html']){const x=await fetch(b2+q),t=await x.text();assert.equal(x.status,200,q);assert.equal(x.headers.get('cache-control'),'no-cache',q);assert.equal(x.headers.get('x-content-type-options'),'nosniff',q);
  assert.ok(t.includes('<title>ذَهَب</title>')&&/لم تُبنَ الواجهة على هذا الخادم بعد/.test(t)&&t.includes('npm run build:web'),'no build: '+q);assert.ok(!/<script|<style|\sstyle=|\son[a-z]+=/i.test(t),'no script or style: '+q)}
 assert.equal((await fetch(b2+'/old/')).status,404,'no build: /old/ is gone too');
 srv2.close();
 console.log('APP ROOT OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
