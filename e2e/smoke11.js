// قبل M3.1 (قرار المدير الفني بتفويض المالك 2026-12-23): الواجهة القديمة في تبويب والجديدة (طبقة web/src/client/) في تبويب آخر على
// التخزين نفسه. يثبت: (1) عملية كتبتها الجديدة لا يمحوها حفظ القديمة، (2) ما أرسلته القديمة لا يعود إلى الطابور من نسخة قديمة في التخزين
// ولا تدور المزامنة بلا نهاية، (3) عملية أرسلتها الجديدة وما زالت في ذاكرة القديمة تُرسل مرة ثانية ولا تُطبَّق مرتين، (4) فاتورة محلية
// لمتجر آخر لا تُضمّ، و(5) ما حذفه المستخدم من العمليات المعلّقة لا يعود.
const http=require('http'),{JSDOM}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const C=require('../web/src/client/index.ts'),{clientOf}=require('../lib/db/client-of.ts');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return true;await wait(50)}return false};
(async()=>{
 const db=await open(':memory:'),srv=http.createServer(createApp(db));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port,url=base+'/';
 const dom=await JSDOM.fromURL(url+'old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,url),o);w.confirm=()=>true}});
 const w=dom.window,ev=s=>w.eval(s);await wait(200);
 ev("AX_.tab='reg';render()");ev("document.querySelector('#rs').value='متجر التبويبين';document.querySelector('#rn').value='المالك';document.querySelector('#rp').value='owner-pass-1';document.querySelector('#rp2').value='owner-pass-1'");
 await ev("registerSubmit()");assert.ok(await until(()=>ev('!!(D.auth&&D.auth.token)&&!syncing')),'logged in');
 const tab={getItem:k=>w.localStorage.getItem(k),setItem:(k,v)=>w.localStorage.setItem(k,v)}; // التبويب الثاني: الواجهة الجديدة على التخزين نفسه
 const stored=()=>JSON.parse(w.localStorage.getItem(C.KEY)),ids=a=>a.map(o=>o.op_id).sort();
 const pr=p=>({prices:{18:p-20000,21:p,24:p+20000}}),rows=async p=>(await clientOf(db).one('SELECT COUNT(*) c FROM price_history WHERE k=21 AND price=?',[p])).c;
 const api=C.createApi((u,o)=>fetch(u,o),()=>C.load(tab).auth.token,base);
 ev('sim=true');
 // 1) الجديدة تكتب Y، ثم القديمة تكتب Z وتحفظ: لا تمحو Y
 const Y=C.enqueue(tab,'price.set',pr(125000));await wait(5);
 ev("enq('price.set',{prices:{18:106000,21:126000,24:146000}},'Z')");const Z=ev('D.outbox.find(o=>o.payload.prices[21]===126000).op_id');
 assert.deepEqual(ids(stored().outbox),[Y.op_id,Z].sort(),'both operations are in storage');
 assert.deepEqual(ids(ev('D.outbox')),[Y.op_id,Z].sort(),'the old tab took Y into its queue');
 assert.equal(ev('D.outbox[0].op_id'),Y.op_id,'in the order of their time');
 // 2) القديمة ترسلهما: لا شيء يعود، والمزامنة تنتهي
 ev('sim=false');await ev('sync()');
 assert.ok(await until(()=>ev('!syncing')),'sync ends');
 assert.deepEqual(stored().outbox,[]);assert.deepEqual(ev('D.outbox'),[]);
 assert.equal(await rows(125000),1);assert.equal(await rows(126000),1);
 const stale=stored();stale.outbox=[{op_id:Z,type:'price.set',payload:pr(126000),t:1,sid:stale.auth.store_id}];w.localStorage.setItem(C.KEY,JSON.stringify(stale)); // نسخة قديمة كتبها تبويب آخر
 ev('save()');assert.deepEqual(stored().outbox,[],'a sent operation never comes back');
 // 3) الجديدة ترسل X الذي كتبته القديمة، والقديمة ما زال في ذاكرتها: تعيد إرساله، والخادم لا يطبّقه مرتين
 ev('sim=true');ev("enq('price.set',{prices:{18:107000,21:127000,24:147000}},'X')");const X=ev('D.outbox.find(o=>o.payload.prices[21]===127000).op_id');
 assert.deepEqual(await C.pushAll(tab,api),{sent:1,applied:1,rejected:[]});
 assert.deepEqual(stored().outbox,[]);assert.deepEqual(ids(ev('D.outbox')),[X],'still in the old tab’s memory');
 ev('sim=false');await ev('sync()');assert.ok(await until(()=>ev('!syncing')));
 assert.equal(await rows(127000),1,'applied once');
 assert.equal((await clientOf(db).one('SELECT COUNT(*) c FROM ops WHERE op_id=?',[X])).c,1);
 assert.equal(ev('D.sl[0].status'),'applied');assert.deepEqual(stored().outbox,[]);assert.deepEqual(ev('D.outbox'),[]);
 // 4) فاتورة محلية لمتجر آخر لا تُضمّ، وفاتورة هذا المتجر تُضمّ مع عمليتها
 ev('sim=true');
 const s4=stored(),sid=s4.auth.store_id,V=C.uid(),Wo=C.uid();
 s4.outbox.push({op_id:V,type:'sale',payload:{},t:Date.now(),sid},{op_id:Wo,type:'sale',payload:{},t:Date.now()+1,sid:'other-store'});
 s4.invL=[{op_id:V,t:Date.now(),no:null},{op_id:Wo,t:Date.now()+1,no:null}];w.localStorage.setItem(C.KEY,JSON.stringify(s4));
 ev('save()');
 assert.deepEqual(ids(ev('D.outbox')),[V,Wo].sort(),'both operations are kept (the other store’s stays parked)');
 assert.deepEqual(ev('D.invL.map(v=>v.op_id)'),[V],'only this store’s local invoice is taken');
 // 5) حذف المعلّقة: لا تعود من نسخة قديمة
 const s5=stored();ev('discardPending()');assert.deepEqual(ev('D.outbox'),[]);
 w.localStorage.setItem(C.KEY,JSON.stringify(s5));ev('save()');
 assert.deepEqual(stored().outbox,[],'discarded operations do not come back');assert.deepEqual(ev('D.invL'),[]);
 console.log('SMOKE11 OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
