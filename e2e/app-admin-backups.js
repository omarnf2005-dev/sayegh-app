// BK.4 (docs/migration-plan.md «15. BK»، موافقة المالك الصريحة 2026-12-30): قسم «النسخ الاحتياطي» في لوحة مالك المنصة، في jsdom على الخادم
// الحقيقي بقاعدة ملف ونسخ حقيقية. يثبت: القسم في القائمة للمالك وحده بعد «المديرون» (والمالية والدعم بلا قسم ولا طلب)، والجدول (الوقت والنوع
// والحجم) والتنبيه، والتنزيل ملفاً باسم النسخة وبمحتواها، ولوحة الاستعادة (ما تفعله، وزر معطّل حتى «استعادة» حرفياً ورمز من 6 أرقام، ورسالة
// الخادم لرمز خاطئ بلا أثر، و«إلغاء»)، ثم الاستعادة نفسها: المتجر اللاحق يختفي، ونسخة ما قبل الاستعادة في الجدول، ورسالة النجاح، والتدقيق
// بتسميته في سجل التدقيق. ثم رفع نسخة من خارج الخادم (BK.5): ملف ليس نسخة مرفوض برسالة الخادم بلا أثر، والنسخة في القائمة «مرفوعة»،
// ولا رفع على PostgreSQL. ومراقب CSP لا يلتقط شيئاً.
const http=require('http'),fs=require('fs'),os=require('os'),path=require('path'),{JSDOM,requestInterceptor,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp,backup}=require('../server'),{totp}=require('../lib/auth/totp.ts'),A=require('../admin');
const {cspWatch}=require('./csp-watch.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dh-e2e-bk-')),bdir=path.join(dir,'backups');
 const db=await open(path.join(dir,'live.db')),srv=http.createServer(createApp(db,{webDir:DIST,backupDir:bdir,uploadDir:path.join(dir,'uploads'),archiveDir:path.join(dir,'archives')}));await new Promise(r=>srv.listen(0,r));const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const owner=await A.createAdmin(db,{name:'owner1',password:'admin-pass-123',role:'owner'}),fin=await A.createAdmin(db,{name:'fin1',password:'admin-pass-123',role:'finance'});
 const sessionOf=async(name,a)=>{const r=await call('POST','/admin/api/login',{name,password:'admin-pass-123',code:totp(a.totp_secret)});return {token:r.token,admin:r.admin}};
 const so=await sessionOf('owner1',owner),sf=await sessionOf('fin1',fin);
 const reg=async n=>{const pw='owner-pass-1';const r=await call('POST','/auth/register',{store_name:n,name:'المالك',password:pw,password_confirm:pw,accept_legal:true});assert.ok(r.store_id,JSON.stringify(r))};
 const stores=()=>db.prepare('SELECT name FROM stores ORDER BY name').all().map(r=>r.name);
 await reg('متجر قبل النسخة');const daily=path.basename(await backup(db,bdir));await reg('متجر بعد النسخة');

 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const vc=new VirtualConsole(),v=[],reqs=[],blobs=[],clicks=[];vc.on('jsdomError',e=>{if(!/navigation/i.test(e.message))console.error(e)});
  let watch;
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
   w.fetch=async(u,o)=>{reqs.push(((o&&o.method)||'GET')+' '+u);if(o&&o.body&&typeof o.body!=='string')o={...o,body:await new Promise((ok,no)=>{const fr=new w.FileReader();fr.onload=()=>ok(Buffer.from(fr.result));fr.onerror=no;fr.readAsArrayBuffer(o.body)})};const r=await fetch(new URL(u,base+'/'),o);if(seed.pg&&String(u).endsWith('/admin/api/backups')){const j=await r.json();j.restore=false;return new Response(JSON.stringify(j),{status:200,headers:{'content-type':'application/json'}})}return r};
   w.URL.createObjectURL=b=>{blobs.push(b);return 'blob:'+base+'/x'+blobs.length};w.URL.revokeObjectURL=()=>{};
   w.HTMLAnchorElement.prototype.click=function(){clicks.push(this.download)};
   w.sessionStorage.setItem('adm_token',seed.token);w.sessionStorage.setItem('adm_admin',JSON.stringify(seed.admin));
   watch=cspWatch(w,base,v)}});
  const w=dom.window,d=w.document,$=s=>d.querySelector(s),text=()=>d.body.textContent;
  const type=(s,val)=>{const el=$(s);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,val);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>{assert.ok(el,'no element to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent.trim()===t);
  const csp=label=>{watch.scan();assert.deepEqual(v,[],'CSP ('+label+'): '+v.join(' | '))};
  const T='section[aria-label="النسخ الاحتياطية"]';
  const rows=()=>[...d.querySelectorAll(T+' tbody tr')].map(r=>[...r.cells].map(c=>c.textContent));
  const nav=()=>[...d.querySelectorAll('nav a')].map(a=>a.textContent.trim());
  return {w,d,$,text,type,click,btn,csp,rows,nav,reqs,blobs,clicks,T}};

 // 1) المالية: لا قسم ولا طلب
 let s=await screen('/app/admin/backups',sf);
 assert.ok(await until(()=>s.text().includes('سجل التدقيق')),'the frame');
 assert.ok(!s.nav().includes('النسخ الاحتياطي'),'no backups section for finance');
 assert.ok(!s.reqs.some(r=>r.includes('/admin/api/backups')),'and no request');
 s.w.close();

 // 2) المالك: القسم بعد «المديرون»، والجدول والتنبيه
 s=await screen('/app/admin/backups',so);
 assert.ok(await until(()=>s.rows().length===1),'one backup');
 const nv=s.nav();assert.equal(nv.indexOf('النسخ الاحتياطي'),nv.indexOf('المديرون')+1,'after the admins');
 assert.equal(s.d.querySelector('h1').textContent,'النسخ الاحتياطي');
 assert.ok(s.text().includes('يأخذ الخادم نسخة كاملة من قاعدة البيانات كل 6 ساعات، ويحتفظ بآخر 14 نسخة يومية. ونسخ ما قبل الاستعادة لا تُحذف.'));
 assert.ok(s.text().includes('النسخة فيها كل بيانات المحلات، ومنها صور الهويات. احفظ الملف في مكان آمن.'));
 assert.ok(!s.text().includes('PostgreSQL'),'SQLite: no PostgreSQL line');
 assert.deepEqual([...s.d.querySelectorAll(s.T+' thead th')].map(t=>t.textContent),['الوقت','النوع','الحجم','']);
 const size=fs.statSync(path.join(bdir,daily)).size,r0=s.rows()[0];assert.equal(r0[1],'يومية');assert.ok(/كيلوبايت|ميغابايت/.test(r0[2]),r0[2]);
 assert.equal(r0[2],(size<1048576?(size/1024).toFixed(1)+' كيلوبايت':(size/1048576).toFixed(1)+' ميغابايت'));
 s.csp('list');
 // التنزيل: ملف باسم النسخة وبمحتواها، بعد رمز التحقق الثنائي (L3): الزر معطّل حتى ستة أرقام، والرمز الخاطئ برسالة الخادم ولا تنزيل
 s.click(s.btn('تنزيل',s.d.querySelector(s.T)));
 assert.ok(await until(()=>s.$('#bk_dl')),'the download panel');assert.equal(s.$('#bk_dl').textContent,'تنزيل '+daily);
 const dlp=s.$('section[aria-labelledby="bk_dl"]'),dgo=()=>s.btn('تنزيل',dlp);
 assert.equal(dlp.querySelector('label[for="bk_dlcode"]').textContent,'رمز التحقق الثنائي');assert.equal(dgo().disabled,true,'no code yet');
 const wrong=String((Number(totp(owner.totp_secret))+1)%1e6).padStart(6,'0');s.type('#bk_dlcode',wrong);await wait(50);assert.equal(dgo().disabled,false);
 s.click(dgo());assert.ok(await until(()=>dlp.querySelector('[role=alert]')&&dlp.querySelector('[role=alert]').textContent==='رمز التحقق غير صحيح'),'a wrong code, refused by the server');
 assert.equal(s.clicks.length,0,'nothing downloaded');
 s.type('#bk_dlcode',totp(owner.totp_secret));await wait(50);s.click(dgo());
 assert.ok(await until(()=>s.clicks.length===1),'downloaded');assert.equal(s.clicks[0],daily);assert.ok(await until(()=>!s.$('#bk_dl')),'the panel closes');
 assert.deepEqual(Buffer.from(await s.blobs[0].arrayBuffer()),fs.readFileSync(path.join(bdir,daily)),'the file itself');
 assert.ok(s.reqs.includes('GET /admin/api/backups/'+daily));
 // لوحة الاستعادة
 s.click(s.btn('استعادة',s.d.querySelector(s.T)));
 assert.ok(await until(()=>s.$('#bk_rt')),'the restore panel');
 const panel=s.$('section[aria-labelledby="bk_rt"]');
 assert.equal(s.$('#bk_rt').textContent,'استعادة النسخة '+daily);
 assert.ok(panel.textContent.includes('كل ما سُجّل بعدها يخرج من القاعدة الحية، ويبقى في نسخة تُؤخذ الآن قبل الاستعادة ولا تُحذف.'));
 assert.ok(panel.textContent.includes('تتوقف الطلبات لحظات أثناء الاستعادة، وتنتهي جلسات من ليسوا في النسخة، وقد تكون أنت منهم.'));
 const go=()=>s.btn('استعادة',panel);
 assert.equal(go().disabled,true,'disabled at first');
 s.type('#bk_c','استعاده');s.type('#bk_code','123456');await wait(50);assert.equal(go().disabled,true,'the word exactly');
 s.type('#bk_c','استعادة');s.type('#bk_code','12345');await wait(50);assert.equal(go().disabled,true,'six digits');
 // رمز خاطئ: رسالة الخادم بلا أثر
 const bad=String((Number(totp(owner.totp_secret))+1)%1e6).padStart(6,'0');s.type('#bk_code',bad);await wait(50);assert.equal(go().disabled,false);
 s.click(go());assert.ok(await until(()=>panel.textContent.includes('رمز التحقق غير صحيح')),'the server message');
 assert.deepEqual(stores(),['متجر بعد النسخة','متجر قبل النسخة'],'nothing restored');
 s.click(s.btn('إلغاء',panel));assert.ok(await until(()=>!s.$('#bk_rt')),'cancel closes the panel');
 // الاستعادة
 s.click(s.btn('استعادة',s.d.querySelector(s.T)));assert.ok(await until(()=>s.$('#bk_rt')));
 s.type('#bk_c','استعادة');s.type('#bk_code',totp(owner.totp_secret));await wait(50);
 s.click(s.btn('استعادة',s.$('section[aria-labelledby="bk_rt"]')));
 assert.ok(await until(()=>s.text().includes('استُعيدت النسخة.')),'done');
 assert.deepEqual(stores(),['متجر قبل النسخة'],'the backup is live');
 const safety=fs.readdirSync(bdir).find(f=>f.startsWith('dhahab-pre-restore-'));assert.ok(safety,'the copy before the restore');
 assert.ok(s.text().includes('استُعيدت النسخة. نسخة ما قبل الاستعادة: '+safety+'.'));
 assert.ok(await until(()=>s.rows().length===2),'the list again, with the copy');
 assert.deepEqual(s.rows().map(r=>r[1]).sort(),['قبل الاستعادة','يومية'].sort());
 assert.ok(!s.$('#bk_rt'),'the panel closed');
 s.csp('restore');
 s.w.close();
 // 2ب) رفع نسخة من خارج الخادم (BK.5): الشرح، والزر معطّل بلا ملف، وملف ليس نسخة برسالة الخادم بلا أثر، ثم النسخة في القائمة «مرفوعة»
 s=await screen('/app/admin/backups',so);
 assert.ok(await until(()=>s.rows().length===2&&s.$('#bk_up')),'the upload section');
 assert.equal(s.$('#bk_up').textContent,'رفع نسخة من خارج الخادم');
 const upSec=s.$('section[aria-labelledby="bk_up"]');
 assert.ok(upSec.textContent.includes('ارفع ملف نسخة نزّلته من هذا الخادم. يُفحص الملف قبل أن يظهر في القائمة: أنه قاعدة بيانات سليمة، وبمخطط هذا الإصدار نفسه، وبسرّ هذا الخادم. والرفع لا يغيّر شيئاً في البيانات، والاستعادة منه بعده بالتأكيد نفسه.'));
 assert.equal(s.d.querySelector('label[for="bk_file"]').textContent,'ملف النسخة');
 const upBtn=()=>s.btn('رفع النسخة',upSec);assert.equal(upBtn().disabled,true,'no file, no upload');
 const pickFile=(bytes,name)=>{const el=s.$('#bk_file');Object.defineProperty(el,'files',{configurable:true,value:[new s.w.File([bytes],name)]});el.dispatchEvent(new s.w.Event('change',{bubbles:true}))};
 const before=fs.readdirSync(bdir).sort();
 pickFile(Buffer.from('not a database at all, but long enough'),'x.db');await wait(50);assert.equal(upBtn().disabled,false);
 s.click(upBtn());assert.ok(await until(()=>upSec.textContent.includes('الملف ليس نسخة قاعدة بيانات صالحة.')),'the server message');
 assert.deepEqual(fs.readdirSync(bdir).sort(),before,'nothing added');
 pickFile(fs.readFileSync(path.join(bdir,daily)),daily);assert.ok(await until(()=>!upSec.textContent.includes('الملف ليس نسخة')),'a new file clears the message');s.click(upBtn());
 assert.ok(await until(()=>s.text().includes('رُفعت النسخة وظهرت في القائمة: ')),'done');
 const upName=fs.readdirSync(bdir).find(f=>f.startsWith('dhahab-upload-'));assert.ok(upName,'the uploaded file');
 assert.ok(s.text().includes('رُفعت النسخة وظهرت في القائمة: '+upName+'.'));
 assert.ok(fs.readFileSync(path.join(bdir,upName)).equals(fs.readFileSync(path.join(bdir,daily))),'byte for byte');
 assert.ok(await until(()=>s.rows().length===3),'the list again');assert.ok(s.rows().some(r=>r[1]==='مرفوعة'),'as «upload»');
 assert.ok(!upSec.textContent.includes('الملف ليس نسخة'),'the old message is gone');
 assert.deepEqual(stores(),['متجر قبل النسخة'],'uploading changes nothing');
 s.csp('upload');s.w.close();
 // 3) على PostgreSQL (الخادم يقول restore false): القائمة والتنزيل وحدهما وسطر يقول ذلك
 s=await screen('/app/admin/backups',{...so,pg:true});
 assert.ok(await until(()=>s.rows().length===3));
 assert.ok(!s.$('#bk_up'),'no upload on PostgreSQL');
 assert.ok(s.text().includes('قاعدة البيانات على PostgreSQL، فالاستعادة من خارج التطبيق. هنا القائمة والتنزيل وحدهما.'));
 assert.equal(s.btn('استعادة',s.d.querySelector(s.T)),undefined,'no restore button');assert.ok(s.btn('تنزيل',s.d.querySelector(s.T)),'download stays');
 s.csp('pg');s.w.close();
 // سجل التدقيق بالتسميتين
 s=await screen('/app/admin/audit',so);
 assert.ok(await until(()=>s.text().includes('استعادة نسخة احتياطية')),'the restore in the audit');
 // التنزيل سُجّل قبل الاستعادة في قاعدة صارت نسخة ما قبل الاستعادة، فلا يظهر هنا؛ وتسميته تظهر بعد تنزيل جديد
 s.w.close();s=await screen('/app/admin/backups',so);assert.ok(await until(()=>s.rows().length===3));s.click(s.btn('تنزيل',s.d.querySelector(s.T)));assert.ok(await until(()=>s.$('#bk_dl')));s.type('#bk_dlcode',totp(owner.totp_secret));await wait(50);s.click(s.btn('تنزيل',s.$('section[aria-labelledby="bk_dl"]')));assert.ok(await until(()=>s.clicks.length===1));s.w.close();
 s=await screen('/app/admin/audit',so);assert.ok(await until(()=>s.text().includes('تنزيل نسخة احتياطية')),'and the download');assert.ok(s.text().includes('رفع نسخة احتياطية'),'and the upload');
 s.csp('audit');s.w.close();
 srv.close();fs.rmSync(dir,{recursive:true,force:true});
 console.log('app-admin-backups OK');
})().catch(e=>{console.error(e);process.exit(1)});
