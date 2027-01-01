// L.2 (plans/logo-plan.md، طلب المالك 2027-01-01): شعار المحل في «معلومات الفاتورة» (/app/invoice-info) في jsdom على الخادم الحقيقي من
// web/dist-e2e/. يثبت: نوع غير مدعوم وما فوق 5 ميغابايت يُرفضان قبل القراءة؛ الصورة تُرسم بأطول ضلع 512 بكسل وتُحفظ WebP بجودة
// تنزل حتى 60 كيلوبايت؛ المعاينة قبل الحفظ؛ الحفظ دون اتصال رسالة لا طابور؛ الحفظ متصلاً يرفعها إلى /store-logo فيقرؤها الجهاز إلى
// ذاكرته (dhahab_invinfo_v1) ويظهر الشعار في رأس لوحة التحكم ومعاينة الفاتورة؛ المفاتيح الثلاثة تُخفيه من الرأس ومن المستندات
// وتطبعه رمادياً (في العملية، بلا الصورة)؛ وجهاز آخر يجلبه بنسخته؛ والحذف يخفيه؛ وتعذّر التصغير برسالته.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const IKEY='dhahab_invinfo_v1';
const le=(n,k)=>{const b=Buffer.alloc(k);b.writeUIntLE(n,0,k);return b};
const webp=(w,h,extra=0)=>{const body=Buffer.concat([Buffer.from([0x10,0,0,0]),le(w-1,3),le(h-1,3),Buffer.alloc(8+extra,7)]);return Buffer.concat([Buffer.from('RIFF'),le(4+8+body.length,4),Buffer.from('WEBP'),Buffer.from('VP8X'),le(body.length,4),body])};
const SMALL='data:image/webp;base64,'+webp(512,256).toString('base64'),MID='data:image/webp;base64,'+webp(512,256,70000).toString('base64');
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات الشعار',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,at='/app/invoice-info')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=false;w.__seen=[];w.__draw=[];w.fetch=(u,o)=>{if(w.__off)return Promise.reject(new TypeError('offline'));w.__seen.push(String(u));return fetch(new URL(u,base),o)};
   // jsdom بلا canvas: صورة وهمية 2000×1000، وما يُرسم ويُطلب من canvas يُسجَّل، والجواب بالحجم الذي يختاره الاختبار
   w.Image=class{set src(v){this._s=v;this.width=2000;this.height=1000;setTimeout(()=>this.onload&&this.onload())}get src(){return this._s}};
   w.HTMLCanvasElement.prototype.getContext=function(){const c=this;return {set imageSmoothingQuality(v){w.__smooth=v},set imageSmoothingEnabled(v){},drawImage(){w.__draw.push([c.width,c.height])}}};
   w.HTMLCanvasElement.prototype.toDataURL=function(type,q){w.__draw.push([type,q]);return w.__mode==='huge'?'data:image/webp;base64,'+'A'.repeat(200000):w.__mode==='mid'&&q>0.6?MID:SMALL};
   w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');
  const click=el=>{assert.ok(el,'nothing to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=t=>[...d.querySelectorAll('button')].find(b=>b.textContent===t);
  const pick=file=>{const el=$('#ii_logo');Object.defineProperty(el,'files',{configurable:true,value:[file]});el.dispatchEvent(new w.Event('change',{bubbles:true}))};
  const note=()=>[...d.querySelectorAll('main [role=alert],main [role=status]')].map(x=>x.textContent).join(' | ');
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY)),inf=()=>JSON.parse(w.localStorage.getItem(IKEY)||'null');
  return {w,d,$,click,btn,pick,note,stored,inf};
 };

 let s=await screen(seedFor(r));
 assert.ok(await until(()=>s.$('#ii_logo')),'the logo section once read');
 assert.equal(s.$('#ii_lg').textContent,'شعار المحل');
 assert.equal(s.$('#ii_logo_img'),null,'no logo yet');assert.equal(s.$('#sh_logo'),null,'none in the header');
 assert.deepEqual(['#ii_logo_header','#ii_logo_docs','#ii_logo_grey'].map(q=>s.$(q).checked),[true,true,false],'the defaults');
 // 1) الرفض قبل القراءة: نوع غير مدعوم، وما فوق 5 ميغابايت
 s.pick(new s.w.File(['<svg/>'],'l.svg',{type:'image/svg+xml'}));
 assert.ok(await until(()=>s.note().includes('نوع الصورة غير مدعوم، استعمل PNG أو JPEG أو WebP')),'type: '+s.note());
 s.pick(new s.w.File([new Uint8Array(5*1024*1024+1)],'l.png',{type:'image/png'}));
 assert.ok(await until(()=>s.note().includes('الصورة أكبر من 5 ميغابايت')),'size: '+s.note());
 assert.equal(s.w.__draw.length,0,'nothing drawn for a refused file');
 // 2) التصغير: 512 بكسل بالنسبة نفسها، بتنعيم عالٍ، WebP بجودة تنزل حتى 60 كيلوبايت؛ ثم المعاينة قبل الحفظ
 s.w.__mode='mid';s.pick(new s.w.File([new Uint8Array([0x89,0x50,0x4e,0x47])],'l.png',{type:'image/png'}));
 assert.ok(await until(()=>s.$('#ii_logo_img')&&s.btn('حفظ الشعار')),'the preview and its save button');
 assert.deepEqual(s.w.__draw,[[512,256],['image/webp',0.9],['image/webp',0.8],['image/webp',0.7],['image/webp',0.6]],'512 px, the quality down to 60 KB');
 assert.equal(s.w.__smooth,'high');
 assert.equal(s.$('#ii_logo_img').src,SMALL);assert.ok(/معاينة الشعار/.test(s.$('#ii_lg').parentElement.textContent));
 assert.equal((await call('GET','/invoice-info',null,r.token)).logo.ver,'','not saved yet');
 // 3) دون اتصال: رسالة، ولا شيء في الطابور
 s.w.__off=true;s.click(s.btn('حفظ الشعار'));
 assert.ok(await until(()=>s.note().includes('حفظ الشعار يحتاج اتصالاً بالإنترنت')),'offline: '+s.note());
 assert.equal(s.stored().outbox.length,0,'never queued');
 // 4) متصلاً: يُرفع، ويُقرأ إلى الجهاز، ويظهر في الرأس ومعاينة الفاتورة
 s.w.__off=false;s.click(s.btn('حفظ الشعار'));
 assert.ok(await until(()=>s.note().includes('حُفظ الشعار')),'saved: '+s.note());
 const ver=(await call('GET','/invoice-info',null,r.token)).logo.ver;assert.match(ver,/^[0-9a-f]{16}$/);
 assert.ok(s.w.__seen.some(u=>u==='/store-logo?v='+ver),'fetched by its version');
 assert.deepEqual([s.inf().info.logo.ver,s.inf().info.logo.data],[ver,SMALL],'kept on the device for offline printing');
 assert.ok(await until(()=>s.$('#sh_logo')&&s.$('#sh_logo').src===SMALL),'in the header');
 assert.equal(s.$('#sh_logo').alt,'شعار المحل');
 assert.ok(s.$('#ii_pv_logo')&&!s.$('#ii_pv_logo').classList.contains('logo-grey'),'in the invoice preview, in colour');
 assert.ok(s.btn('حذف الشعار'),'remove offered');
 // 5) المفاتيح: خارج الرأس والمستندات، ورمادي؛ في العملية بلا الصورة
 s.click(s.$('#ii_logo_grey'));assert.ok(await until(()=>s.$('#ii_pv_logo').classList.contains('logo-grey')),'grey print');
 s.click(s.$('#ii_logo_header'));s.click(s.$('#ii_logo_docs'));
 await wait(60);s.click(s.btn('حفظ معلومات الفاتورة'));
 assert.ok(await until(()=>s.stored().outbox.length===0&&!s.$('#sh_logo')),'the header hides it once saved');
 assert.equal(s.$('#ii_pv_logo'),null,'not on the documents');
 const got=(await call('GET','/invoice-info',null,r.token)).logo;assert.deepEqual([got.docs,got.header,got.grey],[false,false,true]);
 const au=(await call('GET','/audit?type='+encodeURIComponent('رفع شعار المحل'),null,r.token)).rows;assert.equal(au.length,1);
 assert.ok(!JSON.stringify((await call('GET','/audit?type='+encodeURIComponent('معلومات الفاتورة'),null,r.token)).rows).includes('base64'),'no image in the audit');
 s.w.close();
 // 6) جهاز آخر: يجلب الصورة بنسختها، فيظهر الشعار فيه (مع إعادة الإظهار في الرأس)
 await call('POST','/sync/push',{device:'x',ops:[{op_id:'op-lg-1',type:'invoice_info.set',payload:{logo_header:true},t:Date.now()}]},r.token);
 s=await screen(seedFor(r),'/app');
 assert.ok(await until(()=>s.$('#sh_logo')&&s.$('#sh_logo').src===SMALL,10000),'another device fetches it');
 s.w.close();
 // 7) الحذف، ثم تعذّر التصغير
 s=await screen(seedFor(r));assert.ok(await until(()=>s.btn('حذف الشعار')));
 s.click(s.btn('حذف الشعار'));assert.ok(await until(()=>s.note().includes('حُذف الشعار')&&!s.$('#ii_logo_img')),'removed: '+s.note());
 assert.equal((await call('GET','/invoice-info',null,r.token)).logo.ver,'');assert.equal(s.inf().info.logo.data,'');
 assert.ok(await until(()=>!s.$('#sh_logo')),'gone from the header');
 s.w.__mode='huge';s.w.__draw=[];s.pick(new s.w.File([new Uint8Array([1,2,3])],'l.jpg',{type:'image/jpeg'}));
 assert.ok(await until(()=>s.note().includes('تعذّر تصغير الصورة، جرّب صورة أبسط')),'too big at every size: '+s.note());
 assert.deepEqual(s.w.__draw.filter(x=>typeof x[0]==='number'),[[512,256],[384,192],[256,128]],'512, then 384, then 256');
 s.w.close();
 console.log('app-store-logo OK');
 srv.close();process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
