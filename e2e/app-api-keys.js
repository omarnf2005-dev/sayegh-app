// M3.9.4 (خطة M3.9، القرار 6): «API المفتوح» /app/api-keys في jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: الاسم
// مطلوب قبل أي طلب، والمفتاح الجديد يُعرض مرة واحدة بملاحظة الخادم ويعمل في /api/v1، ولا يصل إلى أي تخزين ولا الرابط ولا سجل
// المتصفح، ويختفي عند «تم»، و«نسخ»، والقائمة بوسومها، و«إلغاء» بتأكيد فيتوقف المفتاح، والصفحات و«عرض المزيد»، ودون اتصال رسالة،
// والتوثيق السريع، وغير المالك بلا شاشة ولا طلب، وفي قسم «الإدارة».
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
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
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات المفاتيح',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);await call('POST','/users',{name:'سلمى',role:'accountant',password:'acct-pass-123'},r.token);
 const sl=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'}),ac=await call('POST','/auth/login',{store_id:A,name:'سلمى',password:'acct-pass-123'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,url='/app/api-keys')=>{
  const html=(await (await fetch(base+url)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+url,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=false;w.__req=[];w.__log=[];w.__ok=true;w.confirm=q=>{w.__asked=q;return w.__ok};
   for(const k of ['log','info','warn','error','debug'])w.console[k]=(...a)=>w.__log.push(a.map(String).join(' '));
   Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async t=>{w.__clip=t}}});
   w.fetch=(u,o)=>{w.__req.push([String(u),o&&o.method||'GET']);return w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=t=>[...d.querySelectorAll('main button, main a')].find(b=>b.textContent.trim()===t);
  const type=(el,v)=>{const set=Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set;set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const pick=(el,v)=>{const set=Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype,'value').set;set.call(el,v);el.dispatchEvent(new w.Event('change',{bubbles:true}))};
  const rows=()=>[...d.querySelectorAll('[data-key]')];
  return {w,d,$,press,btn,type,pick,rows,text:()=>$('main').textContent}};
 const v1=async(key,p='/api/v1/prices')=>(await fetch(base+p,{headers:{'x-api-key':key}})).status;

 // 1) المالك
 let s=await screen(seedFor(r));
 assert.equal(s.d.querySelector('nav[aria-label=الأقسام] [aria-current=page]').textContent,'الإدارة','in the admin section');
 assert.ok(await until(()=>/لا مفاتيح/.test(s.text())),'no keys yet');
 // الاسم قبل الطلب
 const posts=()=>s.w.__req.filter(x=>x[1]==='POST'&&x[0].includes('/apikeys')).length;
 await s.press(s.btn('إنشاء المفتاح'));assert.ok(await until(()=>/اسم المفتاح مطلوب/.test(s.text())));
 s.type(s.$('#ak_n'),'ن'.repeat(61));await s.press(s.btn('إنشاء المفتاح'));await wait(200);assert.equal(posts(),0,'refused before any request');
 // مفتاح Sandbox بالصلاحيتين
 s.type(s.$('#ak_n'),'  نظام المحاسبة  ');s.pick(s.$('#ak_s'),'read,pos');s.pick(s.$('#ak_t'),'1');await s.press(s.btn('إنشاء المفتاح'));
 assert.ok(await until(()=>s.$('#ak_key')),'shown');const key=s.$('#ak_key').textContent;
 assert.match(key,/^dhs_test_[0-9a-f]{40}$/);assert.ok(/احتفظ بالمفتاح الآن — لن يُعرض مرة أخرى\./.test(s.$('[role=dialog]').textContent),'the server\'s note');
 assert.equal(await v1(key),200,'the key works');
 assert.ok(await until(()=>s.rows().length===1));let row=s.rows()[0].textContent;
 assert.ok(row.includes('نظام المحاسبة')&&row.includes(key.slice(0,13)+'…')&&row.includes('Sandbox')&&row.includes('read,pos')&&row.includes('إلغاء'),row);assert.ok(!row.includes(key),'the list shows the prefix only');
 assert.equal(s.$('#ak_n').value,'','the form is cleared');
 // «نسخ»
 await s.press(s.btn('نسخ'));assert.ok(await until(()=>/نُسخ المفتاح/.test(s.text())));assert.equal(s.w.__clip,key);
 // لا في التخزين ولا الرابط ولا السجل
 const everywhere=()=>{const all=[];for(const st of [s.w.localStorage,s.w.sessionStorage])for(let i=0;i<st.length;i++)all.push(st.key(i),st.getItem(st.key(i)));return all.join('\n')+s.w.location.href+s.w.__log.join('\n')+s.w.__req.map(x=>x[0]).join('\n')};
 assert.ok(!everywhere().includes(key)&&!everywhere().includes(key.slice(13)),'the key is in no storage, link, request address or console line');
 // «تم»
 await s.press(s.btn('تم'));assert.ok(await until(()=>!s.$('#ak_key')));assert.ok(!s.d.documentElement.outerHTML.includes(key.slice(13)),'gone from the page');
 // مفتاح حقيقي بالقراءة
 s.type(s.$('#ak_n'),'لوحة التقارير');s.pick(s.$('#ak_s'),'read');s.pick(s.$('#ak_t'),'0');await s.press(s.btn('إنشاء المفتاح'));assert.ok(await until(()=>s.$('#ak_key')));const live=s.$('#ak_key').textContent;assert.match(live,/^dhs_live_/);
 await s.press(s.btn('تم'));assert.ok(await until(()=>s.rows().length===2));assert.ok(/^لوحة التقارير/.test(s.rows()[0].textContent),'the newest first');assert.ok(s.rows()[0].textContent.includes('حقيقي'));
 assert.equal(await v1(live,'/api/v1/inventory'),200);assert.equal(await v1(live,'/pos/webhook'),403,'read only');
 // «إلغاء» بتأكيد
 s.w.__ok=false;await s.press(s.btn('إلغاء'));await wait(200);assert.equal(s.w.__asked,'إلغاء هذا المفتاح نهائياً؟');assert.equal(await v1(live),200,'not revoked when not confirmed');
 s.w.__ok=true;await s.press(s.rows()[0].querySelector('button'));assert.ok(await until(()=>/أُلغي المفتاح/.test(s.text())&&/مُلغى/.test(s.rows()[0].textContent)&&!s.rows()[0].querySelector('button')));
 assert.equal(await v1(live),401,'the revoked key stops');assert.equal(await v1(key),200,'the other still works');
 // دون اتصال
 s.w.__off=true;s.type(s.$('#ak_n'),'دون اتصال');await s.press(s.btn('إنشاء المفتاح'));assert.ok(await until(()=>/يتطلب اتصالاً بالإنترنت/.test(s.text())));assert.equal(s.$('#ak_key'),null);
 await s.press(s.rows()[1].querySelector('button'));assert.ok(await until(()=>/يتطلب اتصالاً بالإنترنت/.test(s.text())));s.w.__off=false;
 // التوثيق
 assert.ok(s.$('pre[dir=ltr]').textContent.includes('curl '+base+'/api/v1/prices'),'the quick docs with this server');assert.equal(s.btn('مواصفة OpenAPI (JSON)').getAttribute('href'),base+'/api/v1/openapi.json');
 s.w.close();
 // 2) الصفحات: 201 مفتاحاً آخر
 {const st=db.prepare('INSERT INTO api_keys(id,store_id,name,prefix,key_hash,created_at) VALUES(?,?,?,?,?,?)');db.exec('BEGIN');for(let i=0;i<201;i++)st.run('k'+i,A,'مفتاح '+i,'dhs_live_'+i,crypto.randomBytes(16).toString('hex'),1000+i);db.exec('COMMIT')}
 s=await screen(seedFor(r));assert.ok(await until(()=>s.rows().length===200&&s.btn('عرض المزيد')),'the first page');
 await s.press(s.btn('عرض المزيد'));assert.ok(await until(()=>s.rows().length===203&&!s.btn('عرض المزيد')),'the next page');assert.ok(/^مفتاح 0/.test(s.rows()[202].textContent),'the oldest last');s.w.close();
 // 3) البائع والمحاسب
 for(const x of [sl,ac]){s=await screen(seedFor(x));assert.ok(await until(()=>/المالك وحده يدير مفاتيح API\./.test(s.text())));await wait(200);assert.ok(!s.w.__req.some(q=>q[0].includes('/apikeys')),'no request');s.w.close()}
 srv.close();console.log('app-api-keys OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
