// M3.1.2 (خطة M3.1): شاشة متجر جديد (/app/register) في jsdom على الخادم الحقيقي، من نسخة الاختبار web/dist-e2e/ (تفشل إن غابت).
// يثبت: التبويبان بين الشاشتين بلا إعادة تحميل، والتحقق قبل الإرسال بترتيب registerSubmit في core.js، وقوة كلمة المرور وتطابقها،
// والمستندات القانونية المنشورة (نافذتها، واشتراط الموافقة)، ورسالة الخادم لاسم مستخدم، والتسجيل ثم الدخول إلى المتجر الجديد كما
// finishLogin، وGoogle (زر وهمي) يشترط اسم المتجر والموافقة. وبلا مستندات منشورة لا مربّع موافقة ويُقبل التسجيل.
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),{clientOf}=require('../lib/db/client-of.ts'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e'),CLIENT='e2e-client.apps.googleusercontent.com';
const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048}),jwk={...publicKey.export({format:'jwk'}),kid:'k1',alg:'RS256',use:'sig'};
const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const gTok=sub=>{const now=Math.floor(Date.now()/1000),h=b64({alg:'RS256',kid:'k1',typ:'JWT'}),p=b64({iss:'https://accounts.google.com',aud:CLIENT,sub,email:sub+'@example.com',email_verified:true,name:'ليلى',iat:now,exp:now+3600});
 return h+'.'+p+'.'+crypto.sign('RSA-SHA256',Buffer.from(h+'.'+p),privateKey).toString('base64url')};
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const opts={webDir:DIST,googleClientId:CLIENT,googleFetch:async()=>({ok:true,headers:new Headers({'cache-control':'max-age=3600'}),json:async()=>({keys:[jwk]})})};
 const start=async db=>{const srv=http.createServer(createApp(db,opts));await new Promise(r=>srv.listen(0,r));return {srv,base:'http://localhost:'+srv.address().port}};
 const screen=async(base,p='/app/register')=>{
  const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),nav=[];vc.on('jsdomError',e=>{if(/navigation/i.test(e.message))nav.push(e.message);else console.error(e)});
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.__reqs=[];w.fetch=(u,o)=>{w.__reqs.push(String(u));return fetch(new URL(u,base+'/'),o)};
   w.google={accounts:{id:{initialize(o){w.__gcb=o.callback},renderButton(el,o){w.__gtext=o.text;const b=w.document.createElement('button');b.type='button';b.id='gfake';b.textContent='Google';b.onclick=()=>w.__gcb({credential:w.__cred});el.appendChild(b)}}}}}});
  const w=dom.window,d=w.document,$=s=>d.querySelector(s);assert.ok(await until(()=>$('#lp')||$('#rp')),'rendered '+p);
  const type=(s,v)=>{const el=$(s);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const submit=()=>click(d.querySelector('button[type=submit]'));
  const alert=()=>($('[role=alert]')||{}).textContent;
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY)||'null');
  return {w,d,$,type,click,submit,alert,stored,nav}};
 const fill=(s,o)=>{for(const [k,v] of Object.entries(o))s.type('#'+k,v)};
 const ok={rs:'مجوهرات الفجر',rn:'منى',re:'',rp:'Strong-pass-1',rp2:'Strong-pass-1'};

 // أ) بلا مستندات منشورة
 const db1=await open(':memory:');let {srv,base}=await start(db1);
 // التبويبان: من الدخول إلى متجر جديد والعودة، بلا إعادة تحميل
 let s=await screen(base,'/app/login');s.w.__same=1;
 s.click([...s.d.querySelectorAll('a')].find(a=>a.textContent==='متجر جديد'));
 assert.ok(await until(()=>s.$('#rp')),'register screen');assert.equal(s.w.location.pathname,'/app/register');assert.equal(s.w.__same,1,'no reload');
 assert.equal(s.$('h1').textContent,'متجر جديد');assert.equal(s.$('[aria-current=page]').textContent,'متجر جديد');
 assert.equal(s.$('#rlegal'),null,'no agreement box without published documents');
 assert.ok(await until(()=>s.$('#gfake')),'Google button');assert.equal(s.w.__gtext,'signup_with');
 // التحقق قبل الإرسال، بترتيب core.js
 const steps=[[{rs:'م'},'اكتب اسم المتجر (حرفان على الأقل)'],[{rs:ok.rs,rn:'م'},'اكتب اسم المستخدم (حرفان على الأقل)'],[{rn:ok.rn,re:'not-an-email'},'البريد الإلكتروني غير صالح'],
  [{re:'mona@example.com',rp:'short1'},'كلمة المرور 8 أحرف على الأقل'],[{rp:ok.rp,rp2:'Strong-pass-2'},'تأكيد كلمة المرور لا يطابق كلمة المرور']];
 for(const [f,m] of steps){fill(s,f);s.submit();assert.ok(await until(()=>s.alert()===m),m);await wait(100);assert.ok(!s.w.__reqs.some(u=>u.includes('/auth/register')),'checked before sending: '+m)}
 // قوة كلمة المرور وتطابقها
 fill(s,{rp:'abcdefg'});assert.ok(await until(()=>/قوة كلمة المرور: ضعيفة جداً، 8 أحرف على الأقل/.test(s.$('#rpm').textContent)),'very weak');
 fill(s,{rp:'abcdefgh'});assert.ok(await until(()=>/قوة كلمة المرور: ضعيفة$/.test(s.$('#rpm').textContent)),'weak');
 fill(s,{rp:'abcdefghijkl'});assert.ok(await until(()=>/قوة كلمة المرور: مقبولة$/.test(s.$('#rpm').textContent)),'12 characters count');
 fill(s,{rp:'Abcdefgh'});assert.ok(await until(()=>/قوة كلمة المرور: مقبولة$/.test(s.$('#rpm').textContent)),'mixed case counts');
 fill(s,{rp:'abcdefgh1!'});assert.ok(await until(()=>/قوة كلمة المرور: جيدة$/.test(s.$('#rpm').textContent)),'good');
 fill(s,{rp:'Abcdefgh1234!'});assert.ok(await until(()=>/قوة كلمة المرور: قوية$/.test(s.$('#rpm').textContent)),'strong');
 assert.ok(/غير متطابقتين/.test(s.$('#rpc').textContent));fill(s,{rp:ok.rp,rp2:ok.rp2});
 assert.ok(await until(()=>/متطابقتان/.test(s.$('#rpc').textContent)),'match');
 // اسم متجر مستخدم: رسالة الخادم
 await fetch(base+'/auth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({store_name:'متجر قائم',name:'سعد',password:'owner-pass-9'})});
 fill(s,{rs:'متجر قائم'});s.submit();assert.ok(await until(()=>/اسم المتجر مستخدم بالفعل/.test(s.alert()||'')),'NAME_TAKEN from the server');
 assert.equal(s.stored()&&s.stored().auth,null,'nothing written');
 // التسجيل ثم الدخول
 fill(s,{rs:ok.rs});s.submit();assert.ok(await until(()=>s.w.location.pathname==='/app/'&&!s.nav.length),'registered and logged in');
 let st=s.stored();assert.deepEqual([st.auth.user.name,st.auth.user.role,st.lastStore,st.lastUser,st.sid],['منى','owner',ok.rs,'منى',st.auth.store_id]);
 const me=await (await fetch(base+'/state',{headers:{authorization:'Bearer '+st.auth.token}})).json();assert.ok(me.items,'the session works');
 const row=await clientOf(db1).one('SELECT email FROM users WHERE store_id=? AND name=?',[st.auth.store_id,'منى']);assert.equal(row.email,'mona@example.com','the email was sent');
 s.w.close();srv.close();

 // ب) بمستندات منشورة: النافذة، واشتراط الموافقة، وGoogle
 const db2=await open(':memory:'),now=Date.now();
 for(const [k,t] of [['terms','شروط الاستخدام'],['privacy','سياسة الخصوصية']])
  await clientOf(db2).run("INSERT INTO legal_documents(id,kind,version,title,body,status,published_at,created_at) VALUES(?,?,1,?,?,'published',?,?)",[crypto.randomUUID(),k,t,'**بند أول** مهم\n- نقطة ثانية',now,now]);
 ({srv,base}=await start(db2));s=await screen(base);
 assert.ok(await until(()=>s.$('#rlegal')),'agreement box');
 assert.deepEqual([...s.$('label[for=rlegal]').querySelectorAll('button')].map(b=>b.textContent),['شروط الاستخدام','سياسة الخصوصية']);
 s.click(s.$('label[for=rlegal] button'));assert.ok(await until(()=>s.$('[role=dialog]')),'document dialog');
 assert.equal(s.$('#ldt').textContent,'شروط الاستخدام');assert.equal(s.$('[role=dialog] b').textContent,'بند أول');assert.ok(/• نقطة ثانية/.test(s.$('[role=dialog]').textContent));
 assert.ok(await until(()=>s.d.activeElement&&s.d.activeElement.textContent==='إغلاق'),'focus on close');
 s.click(s.d.activeElement);assert.ok(await until(()=>!s.$('[role=dialog]')),'closed');
 fill(s,ok);s.submit();assert.ok(await until(()=>s.alert()==='يجب الموافقة على شروط الاستخدام وسياسة الخصوصية للمتابعة'),'agreement required');
 // Google: اسم المتجر أولاً، ثم الموافقة
 s.w.__cred=gTok('g-reg');fill(s,{rs:''});s.click(s.$('#gfake'));assert.ok(await until(()=>s.alert()==='اكتب اسم المتجر أولاً ثم اضغط زر Google'),'Google needs the store name');
 fill(s,{rs:'متجر بقوقل'});s.click(s.$('#gfake'));assert.ok(await until(()=>/يجب الموافقة على/.test(s.alert()||'')),'Google needs the agreement');
 s.click(s.$('#rlegal'));assert.ok(await until(()=>s.$('#rlegal').checked));
 s.click(s.$('#gfake'));
 assert.ok(await until(()=>/أُنشئ متجرك بحساب Google\. يمكنك تعيين كلمة مرور من الإعدادات/.test((s.$('[role=status]')||{}).textContent||'')),'Google: told they can set a password');
 assert.ok(await until(()=>s.d.activeElement&&s.d.activeElement.textContent==='متابعة'),'focus on continue');
 assert.notEqual(s.w.location.pathname,'/app/','not yet: the app opens on continue');assert.ok(s.stored().auth,'already logged in');
 s.click(s.d.activeElement);assert.ok(await until(()=>s.w.location.pathname==='/app/'&&!s.nav.length),'registered with Google');
 st=s.stored();assert.equal(st.lastStore,'متجر بقوقل');assert.equal(st.auth.user.role,'owner');
 const acc=await clientOf(db2).all('SELECT kind FROM legal_acceptances WHERE store_id=? ORDER BY kind',[st.auth.store_id]);
 assert.deepEqual(acc.map(x=>x.kind),['privacy','terms'],'the agreement was recorded');s.w.close();
 // وبكلمة المرور مع الموافقة
 s=await screen(base);assert.ok(await until(()=>s.$('#rlegal')));fill(s,{...ok,rs:'متجر الموافقة'});s.click(s.$('#rlegal'));
 assert.ok(await until(()=>s.$('#rlegal').checked));s.submit();assert.ok(await until(()=>s.w.location.pathname==='/app/'&&!s.nav.length),'registered with the agreement');
 assert.equal(s.stored().lastStore,'متجر الموافقة');s.w.close();
 console.log('APP REGISTER OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
