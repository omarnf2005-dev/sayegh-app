// INV.5 (docs/migration-plan.md «12. INV»، أجوبة المالك 2026-12-29): «معلومات الفاتورة» (/app/invoice-info) في jsdom على الخادم الحقيقي،
// من نسخة الاختبار web/dist-e2e/. يثبت: المعلومات تُقرأ من GET /invoice-info بعد المزامنة إلى مفتاح التخزين المستقل dhahab_invinfo_v1
// (ولا شيء منها في dhahab_client_v1)، ولا نموذج قبل قراءتها، والفارغ افتراضياً بلا إظهار، والفحص قبل الطابور برسائل الخادم حرفياً،
// والختم يُصغَّر إلى 400 بكسل PNG، والمعاينة لا تُظهر إلا المكتوب والمُظهر، وinvoice_info.set في الطابور دون اتصال بالقيم كلها، ثم الخادم
// وتدقيقه، وحذف الختم، وجهاز آخر يقرؤه، ومعلومات متجر آخر على الجهاز لا تُعدّ قراءة، وغير المالك لا يرى النموذج، وبطاقتها في «الإدارة».
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const IKEY='dhahab_invinfo_v1',PNG='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الرافدين',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 await call('POST','/users',{name:'علي',role:'seller',password:'seller-pass-1'},r.token);
 const se=await call('POST','/auth/login',{store_id:A,name:'علي',password:'seller-pass-1'});
 const seedFor=(x,fn)=>{const s=mem();C.applyLogin(s,x);if(!fn)return s.getItem(C.KEY);const o=JSON.parse(s.getItem(C.KEY));fn(o);return JSON.stringify(o)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,off=false,info=null,at='/app/invoice-info')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=off;w.__seen=[];w.fetch=(u,o)=>{if(w.__off)return Promise.reject(new TypeError('offline'));w.__seen.push(String(u));return fetch(new URL(u,base),o)};
   // jsdom بلا canvas: صورة وهمية 800×600، وما يرسمه canvas يُسجَّل
   w.Image=class{set src(v){this._s=v;this.width=800;this.height=600;setTimeout(()=>this.onload&&this.onload())}get src(){return this._s}};
   w.HTMLCanvasElement.prototype.getContext=function(){return {drawImage(){}}};
   w.HTMLCanvasElement.prototype.toDataURL=function(type){w.__canvas=[this.width,this.height,type];return w.__big?'data:image/png;base64,'+'A'.repeat(400004):PNG};
   w.localStorage.setItem(C.KEY,seed);if(info)w.localStorage.setItem(IKEY,info)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const btn=t=>[...d.querySelectorAll('button')].find(b=>b.textContent===t);
  const save=async()=>{await wait(60);click(btn('حفظ معلومات الفاتورة'))};
  const notes=()=>[...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent);
  const pick=file=>{const el=$('#ii_stamp');Object.defineProperty(el,'files',{configurable:true,value:[file]});el.dispatchEvent(new w.Event('change',{bubbles:true}))};
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY)),inf=()=>JSON.parse(w.localStorage.getItem(IKEY)||'null');
  const pv=()=>$('#ii_preview')?[...$('#ii_preview').querySelectorAll('p')].map(p=>p.textContent):null;
  return {w,d,$,set,click,btn,save,notes,pick,stored,inf,pv};
 };
 const NONE={address:false,phone:false,license:false,tax_no:false,policy:false,stamp:false};
 const NOLOGO={ver:'',docs:true,header:true,grey:false,data:''},LOGO_OP={logo_docs:true,logo_header:true,logo_grey:false}; // L.2: الشعار في معلوماته، ومفاتيحه في العملية
 const EMPTY={address:'',phone:'',license:'',tax_no:'',policy:'',stamp:'',show:NONE,kurdistan:false,qr:true,logo:NOLOGO};

 // 1) تُقرأ بعد المزامنة إلى مفتاحها المستقل، وفارغة بلا إظهار، والمعاينة اسم المتجر وحده
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.$('#ii_address')),'the form once read');
 assert.ok(s.w.__seen.includes('/invoice-info'),'GET /invoice-info after the sync');
 assert.deepEqual(s.inf(),{sid:A,info:EMPTY},'its own storage key, for this store');
 assert.ok(!JSON.stringify(s.stored()).includes('inv_'),'nothing of it in dhahab_client_v1');
 assert.deepEqual(['address','phone','license','tax_no','policy'].map(k=>[s.$('#ii_'+k).value,s.$('#ii_show_'+k).checked]),Array(5).fill(['',false]));
 assert.equal(s.$('#ii_show_stamp').checked,false);assert.equal(s.$('#ii_stamp_img'),null,'no stamp');
 assert.deepEqual([...s.d.querySelectorAll('main label')].map(l=>l.textContent.trim()).filter(t=>!/^إظهار/.test(t)),
  ['العنوان','الهاتف','رقم الإجازة','الرقم الضريبي','سياسة الإرجاع والاستبدال (سطر واحد)','ختم المحل (صورة)','اختر صورة الشعار (PNG أو JPEG أو WebP، حتى 5 ميغابايت)','طباعة الشعار بالأبيض والأسود (للطابعات الحرارية)','المحل في إقليم كوردستان (الفاتورة بالكوردية والعربية)']);
 assert.deepEqual(s.pv(),['مجوهرات الرافدين','…','نسخة رقمية غير قابلة للتعديل.'],'nothing written: the store name alone');
 // 2) المعاينة تتبع المكتوب والمُظهر وحده
 s.set('#ii_address','بغداد، شارع النهر');s.set('#ii_phone','+964 770 123 4567');
 assert.ok(await until(()=>s.pv().length===3),'written but not shown: not in the preview');
 s.click(s.$('#ii_show_address'));s.click(s.$('#ii_show_phone'));
 assert.ok(await until(()=>JSON.stringify(s.pv())===JSON.stringify(['مجوهرات الرافدين','بغداد، شارع النهر','هاتف +964 770 123 4567','…','نسخة رقمية غير قابلة للتعديل.'])),'shown: '+JSON.stringify(s.pv()));
 s.click(s.$('#ii_show_license'));await wait(60);assert.equal(s.pv().length,5,'shown but empty: not printed');
 // 3) دون اتصال: الرفض قبل الطابور برسائل الخادم حرفياً
 s.w.__off=true;s.w.dispatchEvent(new s.w.Event('offline'));
 const no=async(q,v,m)=>{s.set(q,v);await s.save();assert.ok(await until(()=>s.notes().includes(m)),q+' '+v+': '+JSON.stringify(s.notes()));assert.equal(s.stored().outbox.length,0,'nothing queued');s.set(q,'');};
 await no('#ii_phone','0770-abc','الهاتف: أرقام ومسافات وشرطة، و+ في أوله إن شئت');
 await no('#ii_phone','1234','الهاتف: أرقام ومسافات وشرطة، و+ في أوله إن شئت');
 s.set('#ii_phone','+964 770 123 4567');
 await no('#ii_address','ب'.repeat(201),'العنوان: حتى 200 حرف');
 await no('#ii_address','<b>بغداد</b>','العنوان: لا يُقبل HTML، اكتب نصاً عادياً');
 await no('#ii_policy','سطر\tثانٍ','سياسة الإرجاع والاستبدال: سطر واحد بلا محارف خاصة');
 await no('#ii_license','ر'.repeat(61),'رقم الإجازة: حتى 60 حرف');
 await no('#ii_tax_no','ض'.repeat(61),'الرقم الضريبي: حتى 60 حرف');
 s.set('#ii_address','  بغداد، شارع النهر  ');s.set('#ii_policy','الاستبدال خلال 7 أيام بالفاتورة');s.set('#ii_license','12345');s.set('#ii_tax_no','');s.click(s.$('#ii_show_policy'));
 // 4) الختم: غير الصورة يُرفض، والصورة تُصغَّر إلى 400 بكسل PNG وتُظهَر، والكبيرة بعد التصغير تُرفض
 s.pick(new s.w.File(['x'],'stamp.gif',{type:'image/gif'}));assert.ok(await until(()=>s.notes().includes('ختم المحل: صورة PNG أو JPEG أو WebP صغيرة')),'not png/jpeg/webp');
 s.w.__big=true;s.pick(new s.w.File(['x'],'stamp.jpg',{type:'image/jpeg'}));assert.ok(await until(()=>s.w.__canvas),'drawn');assert.ok(await until(()=>s.notes().includes('ختم المحل: صورة PNG أو JPEG أو WebP صغيرة')),'too big after shrinking');
 assert.equal(s.$('#ii_stamp_img'),null,'not kept');s.w.__big=false;s.w.__canvas=null;
 s.pick(new s.w.File(['x'],'stamp.jpg',{type:'image/jpeg'}));assert.ok(await until(()=>s.$('#ii_stamp_img')),'kept');
 assert.deepEqual(s.w.__canvas,[400,300,'image/png'],'longest side 400, png');assert.equal(s.$('#ii_stamp_img').src,PNG);
 assert.equal(s.$('#ii_show_stamp').checked,true,'a new stamp is shown');assert.ok(s.$('#ii_preview img'),'in the preview');
 s.click(s.$('#ii_kurd'));await s.save();
 assert.ok(await until(()=>s.stored().outbox.length===1),'queued');assert.ok(s.notes().includes('تم الحفظ'));
 let op=s.stored().outbox[0];
 const SAVED={address:'بغداد، شارع النهر',phone:'+964 770 123 4567',license:'12345',tax_no:'',policy:'الاستبدال خلال 7 أيام بالفاتورة',stamp:PNG,show:{address:true,phone:true,license:true,tax_no:false,policy:true,stamp:true},kurdistan:true,qr:true};
 assert.deepStrictEqual([op.type,op.payload,op.sid],['invoice_info.set',{...SAVED,...LOGO_OP},A],'every value, trimmed, and the logo toggles without the image');
 assert.deepEqual([s.stored().auL[0].type,s.stored().auL[0].det],['معلومات الفاتورة','معلومات الفاتورة']);
 assert.equal(s.$('#ii_address').value,'بغداد، شارع النهر','the form follows the queue');
 // L.13.1: والمربع مشغّل فالمعاينة بالكوردية ثم العربية، وما كتبه المالك كما كتبه
 const KPV=['مجوهرات الرافدين','بغداد، شارع النهر','تەلەفۆن / هاتف +964 770 123 4567','ژمارەی مۆڵەت / رقم الإجازة 12345','…','الاستبدال خلال 7 أيام بالفاتورة','کۆپییەکی دیجیتاڵی کە ناگۆڕدرێت.\nنسخة رقمية غير قابلة للتعديل.'];
 assert.ok(await until(()=>JSON.stringify(s.pv())===JSON.stringify(KPV)),'the preview in both: '+JSON.stringify(s.pv()));
 // 5) يُرسل حين يعود الاتصال، ويُدقَّق، والنموذج يتبع ما قُرئ
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0),'sent');
 {const {logo,...got}=await call('GET','/invoice-info',null,r.token);assert.deepEqual(got,SAVED,'on the server');assert.deepEqual(logo,{ver:'',docs:true,header:true,grey:false},'L.1: no logo, the toggles by default');}
 assert.ok(await until(()=>s.inf().info.kurdistan===true),'read back');assert.deepEqual(s.inf().info,{...SAVED,logo:NOLOGO});
 // حذف الختم
 s.click(s.btn('حذف الختم'));assert.ok(await until(()=>!s.$('#ii_stamp_img')),'removed on screen');await s.save();
 assert.ok(await until(()=>s.stored().outbox.length===0&&s.inf().info.stamp===''),'removed on the server');
 const au=(await call('GET','/audit?type='+encodeURIComponent('معلومات الفاتورة'),null,r.token)).rows.map(a=>a.det);
 assert.deepEqual(au.sort(),['العنوان · الهاتف · رقم الإجازة · سياسة الإرجاع والاستبدال · ختم المحل · الإظهار · إقليم كوردستان: نعم','حذف ختم المحل'].sort(),'audited: '+JSON.stringify(au));s.w.close();
 // 6) جهاز آخر يقرؤه، وقبل القراءة لا نموذج
 s=await screen(seedFor(r,x=>{x.readSid=A}),true);await wait(300);
 assert.ok(!s.$('#ii_address'),'no form before it is read');assert.ok(s.notes().includes('لم تُقرأ معلومات الفاتورة على هذا الجهاز بعد: اتصل بالخادم مرة لتظهر وتُعدَّل.'));
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.$('#ii_address')&&s.$('#ii_address').value==='بغداد، شارع النهر'),'read on the other device');
 assert.equal(s.$('#ii_kurd').checked,true);
 // 0025 (طلب المالك 2026-12-31): «إظهار رمز QR للتحقق» مشغّل افتراضياً، والمالك يطفئه ويُحفظ ويُدقَّق
 assert.equal(s.$('#ii_qr').checked,true,'shown by default');assert.ok(s.$('section[aria-labelledby=ii_q]').textContent.includes('إظهار رمز QR للتحقق على الفاتورة وورقة الشراء ومستند المرتجع'));
 s.click(s.$('#ii_qr'));await s.save();
 assert.ok(await until(async()=>s.stored().outbox.length===0&&(await call('GET','/invoice-info',null,r.token)).qr===false),'hidden on the server');
 assert.equal((await call('GET','/audit?type='+encodeURIComponent('معلومات الفاتورة'),null,r.token)).rows[0].det,'رمز QR للتحقق: مخفي');
 s.click(s.$('#ii_qr'));await s.save();assert.ok(await until(async()=>s.stored().outbox.length===0&&(await call('GET','/invoice-info',null,r.token)).qr===true),'shown again');s.w.close();
 // 7) معلومات متجر آخر على الجهاز لا تُعدّ قراءة لهذا المتجر
 s=await screen(seedFor(r,x=>{x.readSid=A}),true,JSON.stringify({sid:'another-store',info:{...EMPTY,address:'غيره'}}));await wait(300);
 assert.ok(!s.$('#ii_address'),'another store\'s info is not this store\'s');s.w.close();
 // 8) غير المالك لا يرى النموذج ولا البطاقة، والمالك يرى البطاقة في «الإدارة»
 s=await screen(seedFor(se));await wait(400);assert.equal(s.$('#ii_address'),null,'not the seller');assert.ok(/المالك وحده يعدّل معلومات الفاتورة/.test(s.$('main').textContent));
 assert.ok(s.inf(),'the seller\'s device still reads it, for printing');s.w.close();
 s=await screen(seedFor(se),false,null,'/app/settings');await wait(400);assert.equal(s.$('a[href="/app/invoice-info"]'),null,'no card for the seller');s.w.close();
 s=await screen(seedFor(r),false,null,'/app/settings');assert.ok(await until(()=>s.$('a[href="/app/invoice-info"]')),'the owner\'s card');
 assert.equal(s.$('a[href="/app/invoice-info"]').textContent,'معلومات الفاتورةالعنوان والهاتف والإجازة والختم وسياسة الإرجاع');
 s.click(s.$('a[href="/app/invoice-info"]'));assert.ok(await until(()=>s.$('h1').textContent==='معلومات الفاتورة'),'opens it');s.w.close();
 srv.close();console.log('app-invoice-info OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
