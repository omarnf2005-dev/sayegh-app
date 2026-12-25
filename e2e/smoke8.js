// واجهة المدفوعات في لوحة مالك المنصة: طرق الاستلام، مراجعة الدفعات، الاعتماد والرفض، والاسترداد
const http=require('http'),crypto=require('crypto'),fs=require('fs'),os=require('os'),path=require('path'),{JSDOM,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp,totp}=require('../server'),B=require('../billing'),A=require('../admin');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const db=await open(':memory:'),up=fs.mkdtempSync(path.join(os.tmpdir(),'dh-e2e-')),srv=http.createServer(createApp(db,{uploadDir:up}));await new Promise(r=>srv.listen(0,r));const url='http://localhost:'+srv.address().port+'/';
 const owner=await A.createAdmin(db,{name:'owner1',password:'admin-pass-123',role:'owner'}),fin=await A.createAdmin(db,{name:'fin1',password:'admin-pass-123',role:'finance'}),sup=await A.createAdmin(db,{name:'sup1',password:'admin-pass-123',role:'support'});
 const api=async(m,p,b,t)=>{const r=await fetch(url+p.replace(/^\//,''),{method:m,headers:{'content-type':'application/json',...(t?{authorization:'Bearer '+t}:{})},body:b?JSON.stringify(b):undefined});return r.json()};
 const ot=(await api('POST','/admin/api/login',{name:'owner1',password:'admin-pass-123',code:totp(owner.totp_secret)})).token;
 const meth=(await api('POST','/admin/api/payment-methods',{kind:'visa',label:'بطاقة فيزا',account_ref:'4111 1111 1111 4242',instructions:'حوّل ثم أرسل الإيصال'},ot)).method;
 const PNG=()=>Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),crypto.randomBytes(300)]);
 const mkStore=async(n)=>{const r=await api('POST','/auth/register',{store_name:n,name:'مالك',password:'password-1',password_confirm:'password-1'});const l=await api('POST','/auth/login',{store_id:r.store_id,name:'مالك',password:'password-1'});return {id:r.store_id,token:l.token}};
 const pay=async(st,plan,period,amount,reference)=>{const o=(await api('POST','/payments/orders',{plan_id:(await B.getPlanByCode(db,plan)).id,period},st.token)).order;const s=await api('POST','/payments/orders/submit',{order_id:o.id,method_id:meth.id,reference_no:reference,paid_at:Date.now(),amount:amount??o.amount_iqd,proof:{name:'r',data:PNG().toString('base64')},ack_refund_policy:true},st.token);assert.equal(s.order.status,'submitted');return o};
 const s1=await mkStore('محل الأول'),s2=await mkStore('محل الثاني'),s3=await mkStore('محل الثالث');
 const o1=await pay(s1,'pro','month',null,'REF-AAA1'),o2=await pay(s2,'basic','month',20000,'REF-BBB2');
 const errs=[],vc=new VirtualConsole();vc.on('jsdomError',e=>{if(!/Not implemented/.test(e.message))errs.push(e.message)});
 const boot=async()=>{const dom=await JSDOM.fromURL(url+'old/admin',{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){w.confirm=()=>true;w.fetch=(u,o)=>fetch(new URL(u,url),o);w.URL.createObjectURL=()=>'blob:test'}});await wait(300);return dom.window};
 const mk=(w)=>({ev:s=>w.eval(s),val:(id,v)=>w.eval(`document.querySelector('#${id}').value=${JSON.stringify(v)}`),txt:s=>w.eval(`document.querySelector('${s}').textContent`)});
 let w=await boot(),{ev,val,txt}=mk(w);val('ln','owner1');val('lp','admin-pass-123');val('lc',totp(owner.totp_secret));await ev("doLogin()");await wait(900);
 assert.ok(txt('#main').includes('دفعات بانتظار المراجعة')&&txt('#main').includes('طلبات استرداد جديدة'),'home counters');
 ev("go('payments')");await wait(900);assert.ok(txt('#ptab').includes('محل الأول')&&txt('#ptab').includes('REF-AAA1')&&txt('#ptab').includes('محل الثاني'),'inbox lists submitted payments');assert.ok(txt('#ptab').includes('مبلغ مخالف'),'mismatch flag shown for the second');
 val('pq','BBB2');ev("S.pay.q=document.querySelector('#pq').value;render()");await wait(800);assert.equal(ev("document.querySelectorAll('#ptab tr.click').length"),1,'search by reference');ev("S.pay.q='';render()");await wait(700);
 // تفاصيل + إيصال + رفض بلا سبب ثم بسبب
 await ev(`payOpen('${o2.id}')`);await wait(900);assert.ok(txt('#mo').includes('أعلام المراجعة')&&txt('#mo').includes('REF-BBB2')&&txt('#mo').includes('20,000')&&txt('#mo').includes('25,000'),'detail shows claimed vs expected');assert.ok(ev("!!document.querySelector('#proofbox img')"),'proof image rendered');
 val('prej','');await ev(`payDecide('${o2.id}','reject')`);await wait(600);assert.ok(txt('#toast').includes('سبب'),'reject reason mandatory');assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id=?').get(o2.id).status,'submitted');
 val('prej','لم يصل المبلغ المدّعى');await ev(`payDecide('${o2.id}','reject')`);await wait(1000);assert.equal(db.prepare('SELECT status FROM payment_orders WHERE id=?').get(o2.id).status,'rejected');
 // اعتماد: يفعّل الاشتراك ويصدر إيصالاً
 await ev(`payOpen('${o1.id}')`);await wait(900);val('pnote','مطابق لكشف الحساب');await ev(`payDecide('${o1.id}','approve')`);await wait(1200);
 const sub=await B.getSubscription(db,s1.id);assert.equal(sub.kind,'paid');assert.equal(sub.plan_id,(await B.getPlanByCode(db,'pro')).id);assert.match(db.prepare('SELECT receipt_no FROM payment_orders WHERE id=?').get(o1.id).receipt_no,/^SUB-\d{4}-0001$/);assert.ok(txt('#toast').includes('SUB-'));
 val('pst','approved');await ev("S.pay.status='approved';render()");await wait(800);assert.ok(txt('#ptab').includes('معتمد')&&txt('#ptab').includes('محل الأول'));
 // الاسترداد
 const rf=await api('POST','/refunds',{order_id:o1.id,reason:'duplicate',details:'دفعت مرتين بالخطأ لنفس الشهر'},s1.token);assert.equal(rf.refund.status,'new');
 ev("S.pay.tab='refunds';render()");await wait(900);assert.ok(txt('#ptab').includes('محل الأول')&&txt('#ptab').includes('تكرار الدفع'));await ev(`refundOpen('${rf.refund.id}')`);await wait(800);assert.ok(txt('#mo').includes('دفعت مرتين'));
 val('ra','99999999');val('rm','زين كاش');val('rr','RF-9');await ev(`refundDecide('${rf.refund.id}','approve')`);await wait(600);assert.ok(txt('#toast').includes('مبلغ'),'amount capped by the payment');
 val('ra','50000');await ev(`refundDecide('${rf.refund.id}','approve')`);await wait(1000);assert.equal(db.prepare('SELECT status,refund_amount FROM refund_requests WHERE id=?').get(rf.refund.id).refund_amount,50000);assert.equal((await B.entitlement(db,s1.id)).status,'cancelled_pending','stop_renewal applied');
 // طرق الاستلام: إضافة وتعديل مع الإخفاء والتحذير
 ev("S.pay.tab='methods';render()");await wait(900);assert.ok(txt('#ptab').includes('•••• 4242')&&!txt('#ptab').includes('4111')&&txt('#ptab').includes('CVV'),'masked hint and warning');
 ev("methodForm()");val('ml','زين كاش');val('mk','zaincash');val('ma','bad;ref');await ev("methodSave('')");await wait(600);assert.ok(txt('#toast').includes('رقم الحساب'),'validation');
 val('ma','07701234567');val('mh','المالك');await ev("methodSave('')");await wait(900);assert.ok(txt('#ptab').includes('زين كاش')&&txt('#ptab').includes('•••• 4567'));
 ev(`methodForm('${meth.id}')`);val('ml','فيزا (محدّثة)');await ev(`methodSave('${meth.id}')`);await wait(900);assert.ok(txt('#ptab').includes('فيزا (محدّثة)')&&txt('#ptab').includes('•••• 4242'),'blank account keeps the number');
 ev("go('audit')");await wait(900);assert.ok(txt('#main').includes('اعتماد دفعة')&&txt('#main').includes('رفض دفعة')&&txt('#main').includes('قرار استرداد')&&txt('#main').includes('إضافة طريقة دفع'));
 // أدوار: المالية ترى المدفوعات بلا زر إضافة طريقة، والدعم لا يراها
 await ev("logout()");await wait(300);({ev,val,txt}=mk(await boot()));val('ln','fin1');val('lp','admin-pass-123');val('lc',totp(fin.totp_secret));await ev("doLogin()");await wait(900);
 assert.ok(txt('header').includes('المدفوعات'));ev("S.pay.tab='methods';go('payments')");await wait(900);assert.ok(!txt('#ptab').includes('+ طريقة استلام'),'finance cannot add methods');
 await ev("logout()");await wait(300);({ev,val,txt}=mk(await boot()));val('ln','sup1');val('lp','admin-pass-123');val('lc',totp(sup.totp_secret));await ev("doLogin()");await wait(900);assert.ok(!txt('header').includes('المدفوعات'),'support has no payments section');
 console.log('JS errors:',errs);assert.equal(errs.length,0);console.log('SMOKE8 OK');fs.rmSync(up,{recursive:true,force:true});srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
