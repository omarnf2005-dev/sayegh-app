// INV.6 (docs/migration-plan.md «12. INV»، «الفاتورة المطبوعة»؛ أجوبة المالك 2026-12-29): الفاتورة المطبوعة في /app/sale و/app/invoices، في
// jsdom على الخادم الحقيقي من نسخة الاختبار web/dist-e2e/. يثبت: الرأس من «معلومات الفاتورة» بما أُظهر وحده (الختم واسم المتجر و«فرع …»
// حين للمتجر فرعان، والعنوان والهاتف، لا الرقم الضريبي غير المُظهر)، و«رقم مؤقت: مؤقت-…» و«يُعطى الرقم النهائي عند المزامنة» دون اتصال ثم
// «رقم S-…»، والتاريخ والساعة بتوقيت بغداد، والزبون، واختيار «مدموجة» قبل الإتمام (سطر واحد لكل قطعة بالوصف، بلا تفصيل) و«مفصّلة»
// (سعر الغرام والذهب والمصنعية والوسم)، والبطاقة بالمصرف أو الجهاز وآخر 4 أرقام ورفض غيرها قبل الطابور برسالة الخادم، والحمولة، وما حُفظ
// في الخادم، وسطر سياسة الإرجاع، والفاتورة نفسها تُفتح من «الفواتير» بطريقتها المحفوظة.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),S=require('../web/src/app/sale.ts'),P=require('../web/src/invoice/print.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const PNG='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const A=(await call('POST','/auth/register',{store_name:'مجوهرات دجلة',name:'أحمد',password:'owner-pass-1'})).store_id;
 const r=await call('POST','/auth/login',{store_id:A,name:'أحمد',password:'owner-pass-1'});
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const ns=mem();C.applyLogin(ns,r);const napi=C.createApi((u,o)=>fetch(u,o),()=>C.load(ns).auth.token,base);
 const T=(await call('GET','/state',null,r.token)).origins[0].name,id={ring:C.uid(),neck:C.uid(),ear:C.uid()},cu=C.uid();
 C.enqueue(ns,'price.set',{prices:{18:98000,21:121000,24:141000}});
 C.enqueue(ns,'invoice_info.set',{address:'بغداد، شارع النهر',phone:'0770 123 4567',tax_no:'T-99',policy:'الاستبدال خلال 7 أيام بالفاتورة',stamp:PNG,show:{address:true,phone:true,tax_no:false,policy:true,stamp:true}});
 C.enqueue(ns,'branch.set',{id:'karrada',name:'الكرادة'});
 C.enqueue(ns,'customer.set',{id:cu,name:'سارة محمود',phone:'07701112233',id_no:'ID-778'});
 for(const [k,name,w,note] of [['ring','خاتم ذهب',4,'محفور باسم سارة'],['neck','قلادة',6,''],['ear','حلق',3,'']])C.enqueue(ns,'item.add',{item:{id:id[k],name,w,k:21,origin:T,stamped:true,status:'جديد',note}});
 assert.equal((await C.pushAll(ns,napi)).applied,7);
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(seed,at='/app/sale')=>{
  const html=(await (await fetch(base+at)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+at,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__off=false;w.print=()=>{w.__printed=(w.__printed||0)+1};w.fetch=(u,o)=>w.__off?Promise.reject(new TypeError('offline')):fetch(new URL(u,base+'/'),o&&{...o,signal:undefined});w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);assert.ok(await until(()=>$('h1')),'rendered');await wait(100);
  const set=(q,v)=>{const el=$(q),P=el.tagName==='SELECT'?w.HTMLSelectElement.prototype:w.HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(P,'value').set.call(el,v);el.dispatchEvent(new w.Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))};
  const click=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  const press=async el=>{assert.ok(el,'the button is there');await wait(60);click(el)};
  const btn=(t,root=d)=>[...root.querySelectorAll('main button')].find(b=>b.textContent.trim()===t);
  const add=async x=>{assert.ok(await until(()=>$(`li[data-id="${x}"] button`)),'offered');await press($(`li[data-id="${x}"] button`));assert.ok(await until(()=>$(`[data-line="${x}"]`)))};
  const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY));
  const rc=()=>$('section[aria-labelledby=rc_t]'),rtext=()=>rc()?rc().textContent:'',lines=()=>[...rc().querySelectorAll('[data-line]')].map(l=>[...l.querySelectorAll('span,p')].map(x=>x.textContent).filter(Boolean));
  return {w,d,$,set,click,press,btn,add,stored,rc,rtext,lines,box:()=>$('#sl_ok'),done:()=>btn('إتمام البيع'),text:()=>$('main').textContent};
 };
 const fm=n=>Math.round(n).toLocaleString('en-US');

 // 1) «مدموجة» بالبطاقة دون اتصال: الرأس، والرقم المؤقت، والزبون، وسطر لكل قطعة بالوصف بلا تفصيل
 let s=await screen(seedFor(r));assert.ok(await until(()=>s.stored().readSid&&s.stored().br.length===2&&JSON.parse(s.w.localStorage.getItem('dhahab_invinfo_v1')||'null')),'read, with the invoice info');
 await s.add(id.ring);await s.add(id.neck);
 assert.ok(s.$('#sl_pm_d').checked&&!s.$('#sl_pm_c').checked,'detailed by default');
 assert.ok(/طريقة عرض الأسعار في الفاتورة/.test(s.text())&&/مفصّلة \(الذهب والمصنعية والوسم\)/.test(s.text())&&/مدموجة \(سعر واحد لكل قطعة\)/.test(s.text()));
 s.click(s.$('#sl_pm_c'));await s.press(s.btn('بطاقة / POS'));assert.ok(await until(()=>s.$('#sl_l4')));
 assert.ok(/المصرف أو الجهاز/.test(s.text())&&/آخر 4 أرقام من البطاقة/.test(s.text()));
 s.set('#sl_card','POS-71');s.click(s.box());
 for(const [q,v,m] of [['#sl_l4','42','اكتب آخر 4 أرقام من البطاقة فقط'],['#sl_l4','4242 1','اكتب آخر 4 أرقام من البطاقة فقط'],['#sl_cb','<b>x</b>','المصرف أو الجهاز: سطر واحد حتى 40 حرفاً بلا HTML'],['#sl_cb','م'.repeat(41),'المصرف أو الجهاز: سطر واحد حتى 40 حرفاً بلا HTML']]){
  s.set(q,v);assert.ok(await until(()=>s.$('#sl_why')&&s.$('#sl_why').textContent===m),q+' '+v);assert.ok(s.done().disabled);s.set(q,'');}
 assert.equal(s.$('#sl_l4').maxLength,4,'four digits at most');assert.equal(s.$('#sl_l4').autocomplete,'off');
 s.set('#sl_cb',' مصرف الرافدين ');s.set('#sl_l4','4242');await s.press(s.btn('ربط بزبون (اختياري)+'));assert.ok(await until(()=>s.$('#sl_cu')));s.set('#sl_cu',cu);
 assert.ok(await until(()=>!s.done().disabled),'ready');
 s.w.__off=true;await s.press(s.done());assert.ok(await until(()=>s.rc()),'the receipt');
 const op=s.stored().outbox.at(-1);
 assert.deepEqual([op.type,op.payload.print_mode,op.payload.card_bank,op.payload.card_last4,op.payload.card_no,op.payload.cust_id],['sale','combined','مصرف الرافدين','4242','POS-71',cu]);
 assert.equal(s.$('#rc_stamp').src,PNG,'the stamp');assert.ok(s.rtext().startsWith('مجوهرات دجلة'),'the store name first');
 const rb=s.$('#rc_br');assert.ok(rb&&/^فرع (الرئيسي|.+)$/.test(rb.textContent),'the branch line, two branches');
 assert.deepEqual([...s.rc().querySelectorAll('[data-head]')].map(x=>x.textContent),['بغداد، شارع النهر','هاتف 0770 123 4567'],'only what is shown: no tax number');
 assert.equal(s.$('#rc_t').textContent,'فاتورة بيع');assert.equal(s.$('#rc_no').textContent,'رقم مؤقت: '+P.tempNo(op.op_id));assert.ok(/^رقم مؤقت: مؤقت-.{6}$/.test(s.$('#rc_no').textContent));
 assert.ok(s.rtext().includes('يُعطى الرقم النهائي عند المزامنة'));
 assert.ok(s.rtext().includes(`التاريخ ${P.bdDate(op.t)} · ${P.bdTime(op.t)} · البائع: أحمد`),'Baghdad date and hour');
 assert.deepEqual([...s.$('#rc_cu').querySelectorAll('span')].map(x=>x.textContent),['الزبون: سارة محمود','الهاتف: 07701112233'],'the saved customer: name and phone, no ID under the limit');
 const L=s.lines();assert.equal(L.length,2);assert.equal(L[0][0],`خاتم ذهب · 4 غ · عيار 21 · ${T}`);assert.equal(L[0][2],'محفور باسم سارة','the description under it');
 assert.ok(!/سعر الغرام|الذهب\d|المصنعية|الوسم/.test(s.rtext().replace('الذهب والمصنعية','')),'combined: no breakdown');assert.equal(L[1].length,2,'name and amount only');
 assert.equal(s.$('#rc_pay').textContent,'بطاقة: مصرف الرافدين · تنتهي بـ 4242 · عملية الجهاز POS-71 · القبض مؤكد ✓');
 assert.equal(s.$('#rc_policy').textContent,'الاستبدال خلال 7 أيام بالفاتورة');assert.ok(/نسخة رقمية غير قابلة للتعديل\./.test(s.rtext()));assert.equal(s.$('#rc_sign'),null,'no signature line on a sale');
 await s.press(s.btn('طباعة'));assert.equal(s.w.__printed,1);
 // L.13.3b: رمز التحقق على الإيصال دون اتصال، بالرمز الذي في الحمولة، وسطر تحته
 const vq=s.rc().querySelector('[data-verify]');assert.ok(vq&&vq.querySelector('svg path'),'the QR is on the paper');assert.equal(vq.dataset.verify,base+'/r/'+op.payload.verify_token);
 assert.ok(vq.textContent.includes('امسح الرمز للتحقق من هذا الإيصال'));
 // 2) الإرسال: الرقم النهائي في الإيصال المفتوح، وما حُفظ في الخادم
 s.w.__off=false;s.w.dispatchEvent(new s.w.Event('online'));assert.ok(await until(()=>s.stored().outbox.length===0&&/^رقم S-/.test(s.$('#rc_no').textContent)),'numbered');
 assert.ok(!s.rtext().includes('يُعطى الرقم النهائي'));
 const sv=(await call('GET','/invoices?op=1',null,r.token)).rows.find(x=>x.op_id===op.op_id);
 assert.deepEqual([sv.print_mode,sv.card_bank,sv.card_last4],['combined','مصرف الرافدين','4242'],'stored with the invoice');
 assert.equal(sv.verify_token,op.payload.verify_token,'L.13.3b: the server kept the device\'s code');
 {const vp=await fetch(base+'/r/'+sv.verify_token);assert.equal(vp.status,200);const vh=await vp.text();assert.ok(vh.includes('رقم '+sv.no)&&vh.includes('سارٍ')&&!vh.includes('سارة'),'the verification page');}assert.equal(s.$('#rc_no').textContent,'رقم '+sv.no);
 await s.press(s.btn('بيع جديد'));
 // 3) «مفصّلة» نقداً: سعر الغرام وتاريخه، والذهب والمصنعية والوسم
 await s.add(id.ear);s.click(s.box());assert.ok(await until(()=>!s.done().disabled));await s.press(s.done());assert.ok(await until(()=>s.rc()));
 const op2=s.stored().outbox.at(-1);assert.equal(op2.payload.print_mode,undefined,'detailed: not sent, the server default');assert.equal(op2.payload.card_bank,undefined);
 const L2=s.lines()[0];assert.equal(L2[0],`حلق · 3 غ · عيار 21 · ${T}`);
 assert.deepEqual(L2.slice(2).filter((_,i)=>i%2===0),[`سعر الغرام (بتاريخ ${P.bdDate(s.stored().ptk[21])})`,'الذهب','المصنعية','الوسم']);
 assert.equal(L2[3],fm(121000),'the gram price');assert.equal(s.$('#rc_pay').textContent,'نقدي · القبض مؤكد ✓');
 assert.ok(await until(()=>s.stored().outbox.length===0));s.w.close();
 // 4) «الفواتير»: الفاتورة نفسها من الخادم بطريقتها المحفوظة
 s=await screen(seedFor(r),'/app/invoices');assert.ok(await until(()=>s.d.querySelector(`[data-op="${op.op_id}"]`)),'listed');
 await s.press(s.btn('عرض / طباعة',s.d.querySelector(`[data-op="${op.op_id}"]`)));assert.ok(await until(()=>s.rc()));
 assert.equal(s.$('#rc_no').textContent,'رقم '+sv.no);assert.equal(s.$('#rc_pay').textContent,'بطاقة: مصرف الرافدين · تنتهي بـ 4242 · عملية الجهاز POS-71 · القبض مؤكد ✓');
 assert.equal(s.lines()[0][2],'محفور باسم سارة');assert.ok(!/سعر الغرام/.test(s.rtext()),'combined, as it was chosen');s.w.close();
 // 5) L.13.1: «المحل في إقليم كوردستان»: الفاتورة نفسها بالكوردية ثم العربية، والشاشة وأزرارها بالعربية كما اختيرت، وخط الكوردية
 C.enqueue(ns,'invoice_info.set',{kurdistan:true});assert.equal((await C.pushAll(ns,napi)).applied,1);
 s=await screen(seedFor(r),'/app/invoices');assert.ok(await until(()=>JSON.parse(s.w.localStorage.getItem('dhahab_invinfo_v1')||'null')?.info.kurdistan===true),'the setting read');
 assert.ok(await until(()=>s.d.querySelector(`[data-op="${op.op_id}"]`)));await s.press(s.btn('عرض / طباعة',s.d.querySelector(`[data-op="${op.op_id}"]`)));
 assert.ok(await until(()=>s.rc()&&s.rc().dataset.invLang==='ckb_ar'),'two languages');assert.ok(s.rc().classList.contains('inv-ckb'));
 assert.ok(!s.d.querySelector('link[href*="fonts.googleapis"]'),'U-fonts: the Kurdish font is the app\'s own (fonts.css), no Google link');assert.equal(s.d.documentElement.lang,'ar','the screen stays Arabic');
 assert.equal(s.$('#rc_t').textContent,'پسوولەی فرۆشتن / فاتورة بيع');assert.equal(s.$('#rc_no').textContent,'ژمارە / رقم '+sv.no);
 assert.deepEqual([...s.rc().querySelectorAll('[data-head]')].map(x=>x.textContent),['بغداد، شارع النهر','تەلەفۆن / هاتف 0770 123 4567'],'the address as typed, the label in both');
 assert.equal(s.$('#rc_pay').textContent,'کارت / بطاقة: مصرف الرافدين · ژمارەکانی کۆتایی / تنتهي بـ 4242 · کرداری ئامێر / عملية الجهاز POS-71 · وەرگرتن پشتڕاستکراوە / القبض مؤكد ✓');
 assert.equal(s.lines()[0][0],`خاتم ذهب · 4 گ / غ · عەیار / عيار 21 · ${T}`);assert.equal(s.$('#rc_policy').textContent,'الاستبدال خلال 7 أيام بالفاتورة','the policy as typed');
 assert.ok(s.rtext().includes('کۆی گشتی / الإجمالي')&&s.rtext().includes('کۆپییەکی دیجیتاڵی کە ناگۆڕدرێت.\nنسخة رقمية غير قابلة للتعديل.'));
 assert.ok(s.btn('طباعة'),'the print button in the screen language');assert.ok(s.rc().querySelector('[data-verify]'),'the QR, shown by default');s.w.close();
 // 0025: المالك يخفي رمز QR فلا يُطبع على الإيصال نفسه، ورمزه وصفحته باقيان
 C.enqueue(ns,'invoice_info.set',{qr:false});assert.equal((await C.pushAll(ns,napi)).applied,1);
 s=await screen(seedFor(r),'/app/invoices');assert.ok(await until(()=>JSON.parse(s.w.localStorage.getItem('dhahab_invinfo_v1')||'null')?.info.qr===false),'the setting read');
 assert.ok(await until(()=>s.d.querySelector(`[data-op="${op.op_id}"]`)));await s.press(s.btn('عرض / طباعة',s.d.querySelector(`[data-op="${op.op_id}"]`)));
 assert.ok(await until(()=>s.rc()));assert.equal(s.rc().querySelector('[data-verify]'),null,'no QR on the paper');assert.ok(!s.rtext().includes('امسح الرمز للتحقق'),'nor its line');
 assert.equal((await fetch(base+'/r/'+sv.verify_token)).status,200,'the page still works');s.w.close();
 srv.close();console.log('app-invoice-print OK');process.exit(0);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
