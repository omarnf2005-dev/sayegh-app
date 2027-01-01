// C.3 (docs/migration-plan.md «9. P6» و«18»): الكوبون في صفحة الاشتراك للمتجر، في jsdom على الخادم الحقيقي من web/dist-e2e/. يثبت: حقل
// الكوبون عند الاشتراك، والرمز الخطأ برسالة الخادم تحت الحقل والمبلغ كما هو، والرمز الصحيح بحروف صغيرة يعرض السعر والخصم والمبلغ
// المطلوب من الخادم، و«إزالة» تعيد المبلغ، والطلب بالكوبون بمبلغ العرض نفسه ورمزه، والإيصال بعد القبول بالسعر والخصم والمدفوع، ولا
// حقل للكوبون في الترقية.
const http=require('http'),fs=require('fs'),path=require('path'),{JSDOM,requestInterceptor}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server'),C=require('../web/src/client/index.ts'),P=require('../payments'),K=require('../lib/domain/coupons.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch{}await wait(25)}return false};
const DIST=path.join(__dirname,'..','web','dist-e2e');
const mem=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v))}};
const IQD=n=>n.toLocaleString('en-US')+' د.ع';
(async()=>{
 if(!fs.existsSync(path.join(DIST,'index.html')))throw new Error('لا نسخة اختبار في web/dist-e2e/: شغّل npm run build:web:e2e أولاً');
 const UP=fs.mkdtempSync(path.join(require('os').tmpdir(),'sub-coupon-'));
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{webDir:DIST,uploadDir:UP}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port;
 const call=async(m,p,b,t)=>{const r=await fetch(base+p,{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 await P.saveMethod(db,{kind:'zaincash',label:'زين كاش المنصة',account_holder:'صاحب المنصة',account_ref:'07700000000',instructions:'حوّل ثم أرسل الإيصال'});
 await K.createCoupon(db,{code:'WELCOME20',kind:'percent',value:20,max_uses:5});
 const X=(await call('POST','/auth/register',{store_name:'مجوهرات الكوبون',name:'سارة',password:'owner-pass-1',accept_legal:true})).store_id;
 const xo=await call('POST','/auth/login',{store_id:X,name:'سارة',password:'owner-pass-1'});
 const view=await call('GET','/subscription',null,xo.token),price=view.plans.find(p=>p.code==='pro').prices.month,disc=Math.floor((2*price*20+100)/200);
 const seedFor=x=>{const s=mem();C.applyLogin(s,x);return s.getItem(C.KEY)};
 const Local=()=>({interceptors:[requestInterceptor(r=>r.url.startsWith(base+'/')?undefined:new Response('',{status:404}))]})
 const screen=async(p,seed)=>{
  const html=(await (await fetch(base+p)).text()).replace(/<script type="module" crossorigin/g,'<script defer');
  const dom=new JSDOM(html,{url:base+p,runScripts:'dangerously',resources:Local(),pretendToBeVisual:true,beforeParse(w){
   w.__req=[];w.fetch=(u,o)=>{w.__req.push(String(u));return fetch(new URL(u,base+'/'),o&&{...o,signal:undefined})};w.confirm=()=>true;if(seed)w.localStorage.setItem(C.KEY,seed)}});
  const w=dom.window,d=w.document,$=q=>d.querySelector(q);
  const click=el=>{assert.ok(el,'nothing to click');el.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}))};
  const btn=(t,root=d)=>[...root.querySelectorAll('button')].find(b=>b.textContent===t);
  const card=n=>[...d.querySelectorAll('#sb_plans li[aria-label]')].find(l=>l.getAttribute('aria-label')===n);
  const type=(q,v)=>{const el=$(q);Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,v);el.dispatchEvent(new w.Event('input',{bubbles:true}))};
  return {w,d,$,click,btn,card,type}};

 let s=await screen('/app/subscription',seedFor(xo));
 assert.ok(await until(()=>s.card('الاحترافية')&&s.btn('اشتراك',s.card('الاحترافية'))),'subscribe from the trial');
 s.click(s.btn('اشتراك',s.card('الاحترافية')));
 assert.ok(await until(()=>s.$('#sb_amount')&&s.$('#sb_coupon')),'the amount and the coupon field');
 assert.ok(s.$('#sb_amount').textContent.startsWith('المبلغ: '+IQD(price)),'no discount yet: '+s.$('#sb_amount').textContent);
 assert.equal(s.btn('تطبيق').disabled,true,'nothing to apply while empty');
 // a wrong code: the server's message under the field, the amount as it was
 s.type('#sb_coupon','NOPE1234');s.click(s.btn('تطبيق'));
 assert.ok(await until(()=>s.$('#sb_coupon-note')&&s.$('#sb_coupon-note').textContent==='رمز الكوبون غير صالح'),'the server message: '+((s.$('#sb_coupon-note')||{}).textContent));
 assert.equal(s.$('#sb_discount'),null);assert.ok(s.$('#sb_amount').textContent.startsWith('المبلغ: '+IQD(price)));
 // the right code in lower case: price, discount and amount due from the server
 s.type('#sb_coupon','welcome20');s.click(s.btn('تطبيق'));
 assert.ok(await until(()=>s.$('#sb_discount')),'the discount lines');
 assert.equal(s.$('#sb_discount').textContent,'السعر: '+IQD(price)+'الخصم (كوبون WELCOME20): −'+IQD(disc));
 assert.ok(s.$('#sb_amount').textContent.startsWith('المبلغ المطلوب: '+IQD(price-disc)),'the amount due: '+s.$('#sb_amount').textContent);
 assert.equal(s.$('#sb_coupon').disabled,true);assert.equal(s.$('#sb_coupon-note'),null,'no error left');
 // remove, then apply again
 s.click(s.btn('إزالة'));assert.ok(await until(()=>!s.$('#sb_discount')&&s.$('#sb_amount').textContent.startsWith('المبلغ: '+IQD(price))),'removed');
 assert.equal(s.$('#sb_coupon').value,'');
 s.type('#sb_coupon','WELCOME20');s.click(s.btn('تطبيق'));assert.ok(await until(()=>s.$('#sb_discount')));
 // the order carries the coupon and the amount of the quote
 s.click(s.btn('إنشاء طلب الدفع'));
 assert.ok(await until(()=>s.$('#sb_order')),'the order');
 const ord=(await call('GET','/payments/orders',null,xo.token)).orders[0];
 assert.deepEqual([ord.amount_iqd,ord.list_price_iqd,ord.discount_iqd,ord.coupon_code],[price-disc,price,disc,'WELCOME20']);
 assert.ok(s.$('#sb_order').textContent.includes(IQD(price-disc)),'pay the discounted amount');
 s.w.close();
 // approved: the receipt shows price, discount and what was paid
 await P.submitProof(db,X,null,{order_id:ord.id,method_id:(await call('GET','/payments/methods',null,xo.token)).methods[0].id,reference_no:'ZC-C3',paid_at:Date.now(),amount:price-disc,proof:{data:Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3,4]).toString('base64')},ack_refund_policy:true},{uploadDir:UP});
 await P.approveOrder(db,ord.id,{actor:'مدير'});
 s=await screen('/app/subscription',seedFor(xo));
 const oli=()=>[...s.d.querySelectorAll('#sb_orders li')].find(l=>/معتمد/.test(l.textContent));
 assert.ok(await until(()=>oli()&&s.btn('الإيصال',oli())),'approved, with its receipt');
 s.click(s.btn('الإيصال',oli()));
 assert.ok(await until(()=>s.$('#sb_rc_price')),'the receipt lines');
 assert.equal(s.$('#sb_rc_price').textContent,'السعر: '+IQD(price)+' · الخصم (كوبون WELCOME20): −'+IQD(disc));
 assert.ok(s.$('#sb_receipt').textContent.includes('المدفوع: '+IQD(price-disc)),'paid: '+s.$('#sb_receipt').textContent);
 // an upgrade has no coupon field (first payment only)
 s.w.close();
 s=await screen('/app/subscription',seedFor(xo));
 const up=()=>s.card('المتقدمة')&&s.btn('ترقية الآن',s.card('المتقدمة'));
 assert.ok(await until(up),'the upgrade button');{s.click(up());assert.ok(await until(()=>s.$('#sb_amount')),'the upgrade quote');assert.equal(s.$('#sb_coupon'),null,'no coupon on an upgrade');}
 console.log('app-sub-coupon OK');
 srv.close();fs.rmSync(UP,{recursive:true,force:true});process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
