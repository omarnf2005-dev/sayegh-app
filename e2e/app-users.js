// M3.2.6 (خطة M3.2): شاشة المستخدمين (/app/users) في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/ (تفشل إن غابت). يثبت:
// القائمة (الدور، والمالك بلا زر تعطيل لنفسه)، وإضافة بائع ومحاسب ورسائل الخادم (القصيرة والمكرر)، والتعطيل وأنه يقطع الدخول ثم
// التفعيل، وإعادة تعيين كلمة المرور (القصيرة لا تُرسل)، وإعادة ضبط التحقق الثنائي بتأكيد، وصفحات من 500 و«عرض المزيد»، ودون اتصال،
// وأن غير المالك لا يرى القائمة، والروابط.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,ResourceLoader}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{totp}=require('../lib/auth/totp.ts'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات المستخدمين',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 const login=(name,password)=>call('POST','/auth/login',{store_id:A,name,password});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 class Local extends ResourceLoader{fetch(url,o){return url.startsWith(base+'/')?super.fetch(url,o):null}}
 const screen=async(seed,at='/app/users',off=false)=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:new Local(),pretendToBeVisual:true,beforeParse(w){
   w.__confirm=[];w.__yes=true;w.confirm=m=>{w.__confirm.push(m);return w.__yes};w.__upd=[];w.__posts=0;
   w.fetch=(u,o)=>{if(off)return Promise.reject(new TypeError('offline'));if(String(u).endsWith('/users/update'))w.__upd.push(JSON.parse(o.body));if(String(u).endsWith('/users')&&o&&o.method==='POST')w.__posts++;return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const rows=()=>[...d.querySelectorAll('section[aria-label="قائمة المستخدمين"] li')];
  const row=n=>rows().find(li=>li.querySelector('b').textContent===n);
  const inRow=(n,t)=>{const li=row(n);return li&&[...li.querySelectorAll('button')].find(b=>b.textContent===t)};
  const btn=t=>[...d.querySelectorAll('main button')].find(b=>b.textContent===t);
  const press=async el=>{await wait(60);click(el)};
  const notes=()=>[...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent);
  return {w,d,$,set,click,rows,row,inRow,btn,press,notes,text:()=>$('main').textContent}};
 const say=async(s,t,why)=>assert.ok(await until(()=>s.notes().includes(t)),why+': '+t);

 // 1) القائمة والإضافة
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.row('أحمد')),'the list');
 assert.ok(/مالك/.test(s.row('أحمد').textContent));assert.equal(s.inRow('أحمد','تعطيل'),undefined,'no disable button for oneself');assert.ok(s.inRow('أحمد','إعادة كلمة المرور'));
 await s.press(s.btn('إضافة'));await say(s,'اكتب اسم المستخدم','no name');
 s.set('#un','علي');s.set('#up','short');await s.press(s.btn('إضافة'));await say(s,'كلمة المرور 8 أحرف على الأقل','a short password');
 assert.equal(s.w.__posts,0,'checked before any request');
 s.set('#up','seller-pass-1');await s.press(s.btn('إضافة'));await say(s,'تمت الإضافة','added');
 assert.ok(await until(()=>s.row('علي')&&/بائع/.test(s.row('علي').textContent)),'shown, as a seller');assert.deepEqual([s.$('#un').value,s.$('#up').value],['',''],'cleared');
 s.set('#un','علي');s.set('#up','seller-pass-2');await s.press(s.btn('إضافة'));await say(s,'الاسم مستخدم','a taken name');
 s.set('#un','سارة');s.set('#ur','accountant');s.set('#up','acct-pass-1');await s.press(s.btn('إضافة'));assert.ok(await until(()=>s.row('سارة')&&/محاسب/.test(s.row('سارة').textContent)),'an accountant');
 assert.ok((await login('سارة','acct-pass-1')).token,'the accountant can sign in');
 // 2) التعطيل والتفعيل
 await s.press(s.inRow('علي','تعطيل'));await say(s,'تم التعطيل — انقطعت جلساته فوراً','disabled');
 assert.ok(await until(()=>/معطَّل/.test(s.row('علي').textContent)&&s.inRow('علي','تفعيل')),'shown disabled');assert.equal((await login('علي','seller-pass-1')).token,undefined,'cannot sign in');
 await s.press(s.inRow('علي','تفعيل'));await say(s,'تم التفعيل','enabled');assert.ok((await login('علي','seller-pass-1')).token,'signs in again');
 // 3) إعادة تعيين كلمة المرور
 await s.press(s.inRow('علي','إعادة كلمة المرور'));assert.ok(await until(()=>s.row('علي').querySelector('input[type=password]')),'the field in the row');
 const fid='#'+s.row('علي').querySelector('input').id;s.set(fid,'short77');await s.press(s.row('علي').querySelector('button[type=submit]'));
 await say(s,'كلمة المرور الجديدة 8 أحرف على الأقل','too short');assert.equal(s.w.__upd.filter(b=>'password' in b).length,0,'not sent');
 s.set(fid,'new-seller-1');await s.press(s.row('علي').querySelector('button[type=submit]'));await say(s,'تمت إعادة تعيين كلمة المرور','reset');
 assert.ok(await until(()=>!s.row('علي').querySelector('input[type=password]')),'the field closes');assert.ok((await login('علي','new-seller-1')).token,'the new password works');
 // 4) إعادة ضبط التحقق الثنائي بتأكيد
 const st=await login('علي','new-seller-1'),{secret}=await call('POST','/auth/totp/setup',{},st.token);await call('POST','/auth/totp/enable',{code:totp(secret)},st.token);s.w.close();
 s=await screen(seedFor(r));assert.ok(await until(()=>s.inRow('علي','إعادة ضبط 2FA')&&/2FA/.test(s.row('علي').textContent)),'2FA shown');
 s.w.__yes=false;await s.press(s.inRow('علي','إعادة ضبط 2FA'));await wait(200);assert.equal(s.w.__confirm.length,1);assert.ok(/إعادة ضبط التحقق الثنائي لهذا المستخدم؟/.test(s.w.__confirm[0]));
 assert.equal(s.w.__upd.length,0,'declined: nothing sent');
 s.w.__yes=true;await s.press(s.inRow('علي','إعادة ضبط 2FA'));await say(s,'أُعيد الضبط','reset');assert.ok(await until(()=>!s.inRow('علي','إعادة ضبط 2FA')),'no more 2FA');
 assert.ok((await login('علي','new-seller-1')).token,'signs in without a code');s.w.close();
 // 5) صفحات من 500
 const ins=db.prepare?db:null;assert.ok(ins,'the test database');
 for(let i=0;i<505;i++)db.prepare('INSERT INTO users(id,store_id,name,role,salt,hash,has_pw) VALUES(?,?,?,?,?,?,0)').run(C.uid(),A,'م'+String(i).padStart(3,'0'),'seller','x','x');
 s=await screen(seedFor(r));assert.ok(await until(()=>s.rows().length===500),'500 on the first page');assert.ok(s.btn('عرض المزيد'),'show more');
 await s.press(s.btn('عرض المزيد'));assert.ok(await until(()=>s.rows().length===508),'the rest');assert.equal(s.btn('عرض المزيد'),undefined,'no more');
 assert.equal(new Set(s.rows().map(li=>li.querySelector('b').textContent)).size,508,'no row twice');s.w.close();
 // 6) دون اتصال، وغير المالك، والروابط
 s=await screen(seedFor(r),'/app/users',true);assert.ok(await until(()=>/تعذّر التحميل \(أوفلاين\)/.test(s.text())),'offline');s.w.close();
 s=await screen(seedFor(st));await wait(300);assert.equal(s.rows().length,0);assert.ok(/المالك وحده يدير المستخدمين/.test(s.text()));s.w.close();
 const links=async x=>{const h=await screen(seedFor(x),'/app/settings');const l=[...h.d.querySelectorAll('main a')].map(a=>a.getAttribute('href'));h.w.close();return l};
 const ol=await links(r);assert.ok(ol.includes('/app/users'));assert.ok(!ol.includes('/'),'no card to the old interface any more');assert.ok(!(await links(st)).includes('/app/users'));
 const o=await JSDOM.fromURL(base+'/old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,x)=>fetch(new URL(u,base+'/'),x);w.localStorage.setItem(C.KEY,seedFor(r))}});
 assert.ok(await until(()=>o.window.eval('!!D.auth&&!syncing')),'old app logged in');
 o.window.eval("view='us';render()");assert.ok(await until(()=>o.window.document.querySelector('#nwu a')),'the link in the old users');
 assert.equal(o.window.document.querySelector('#nwu a').getAttribute('href'),'/app/users');o.window.close();
 console.log('APP USERS OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
