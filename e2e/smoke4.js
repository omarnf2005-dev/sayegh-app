// اختبار انحدار: قائمة الورش/القائمة المنسدلة مع بطء الشبكة وفشل الخادم (محاكاة بيئة بطيئة)
const http=require('http'),{JSDOM,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const db=await open(':memory:'),srv=http.createServer(createApp(db));await new Promise(r=>srv.listen(0,r));
 const url='http://localhost:'+srv.address().port+'/';let slowOnce=false,failN=0,calls=0;
 const errs=[],vc=new VirtualConsole();vc.on('jsdomError',e=>{if(!/Not implemented/.test(e.message))errs.push(e.message)});
 const dom=await JSDOM.fromURL(url+'old/',{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){w.confirm=()=>true;w.fetch=async(u,o)=>{
  if(String(u).startsWith('/ops/overview')){calls++;if(slowOnce){slowOnce=false;await wait(1500)}if(failN>0){failN--;return new Response('{"error":"SERVER","message":"خطأ داخلي"}',{status:500,headers:{'content-type':'application/json'}})}}
  return fetch(new URL(u,url),o)}}});
 const w=dom.window,ev=s=>w.eval(s),val=(id,v)=>ev(`document.querySelector('#${id}').value=${JSON.stringify(v)}`);await wait(300);
 ev("AX_.tab='reg';render()");val('rs','متجر الورش');val('rn','المالك');val('rp','owner-pass-1');val('rp2','owner-pass-1');await ev("registerSubmit()");await wait(800);
 // أ) طلب تحميل بطيء بدأ قبل الحفظ: الورشة تظهر فوراً (تفاؤلياً) ولا يطغى عليها رد قديم
 slowOnce=true;ev("D._t_ops=0;view='wk';render()");await wait(100);
 ev("WK_.ws=1;render()");val('ws_n','ورشة النجف');val('ws_p','07701112233');ev("wsSave()");
 assert.equal(ev("D.ops.workshops.length"),1,'shown immediately (optimistic)');assert.ok(ev("document.querySelector('#app').textContent").includes('ورشة النجف'),'listed immediately');
 ev("WK_.no=1;render()");assert.equal(ev("document.querySelectorAll('#wo_ws option').length"),1,'dropdown lists the workshop immediately');assert.ok(ev("document.querySelector('#wo_ws').textContent").includes('ورشة النجف'));
 await wait(4500);
 assert.equal(db.prepare('SELECT COUNT(*) c FROM workshops').get().c,1,'saved on the server');
 assert.equal(ev("D.ops.workshops.length"),1,'stale response did not erase it');assert.ok(ev("D.ops.workshops[0].token"),'replaced by authoritative server data');
 assert.equal(ev("document.querySelectorAll('#wo_ws option').length"),1);
 // ب) فشل الخادم: خطأ ظاهر وليس صامتاً، والقوائم تبقى صالحة، ثم تعافٍ
 failN=2;ev("ensure('ops','/ops/overview',0,true)");await wait(600);
 assert.equal(ev("D._e_ops"),'خطأ داخلي');assert.ok(ev("document.querySelector('#app').textContent").includes('تعذّر التحميل'),'visible error');assert.equal(ev("D.ops.workshops.length"),1,'cached list stays usable');
 failN=0;ev("ensure('ops','/ops/overview',0,true)");await wait(600);assert.equal(ev("D._e_ops"),'','recovers');
 // ج) رفض عملية يظهر فوراً بسببه
 ev("enq('workshop.set',{id:uid(),name:'x',phone:'12'},'t')");await wait(900);
 const tt=ev("document.querySelector('#toast').textContent");assert.ok(tt.includes('رُفضت')&&tt.includes('رقم الهاتف'),'rejection shown with reason: '+tt);
 // د) الموردون بنفس الآلية
 ev("view='sp';render();SP_.sup=1;render()");val('sp_n','مورد دبي');ev("spSave()");ev("SP_.po=1;render()");assert.equal(ev("document.querySelectorAll('#po_s option').length"),1,'supplier dropdown immediate');
 await wait(2500);assert.equal(db.prepare('SELECT COUNT(*) c FROM suppliers').get().c,1);
 console.log('JS errors:',errs);assert.equal(errs.length,0);console.log('SMOKE4 OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
