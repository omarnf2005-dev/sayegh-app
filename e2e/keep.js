const http=require('http'),{JSDOM}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const db=await open(':memory:'),srv=http.createServer(createApp(db));await new Promise(r=>srv.listen(0,r));
 const url='http://localhost:'+srv.address().port+'/';
 const dom=await JSDOM.fromURL(url+'old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,url),o)}});
 const w=dom.window,ev=s=>w.eval(s);await wait(200);
 ev("AX_.tab='reg';render()");ev("document.querySelector('#rs').value='متجر الكتابة';document.querySelector('#rn').value='المالك';document.querySelector('#rp').value='owner-pass-1';document.querySelector('#rp2').value='owner-pass-1'");
 await ev("registerSubmit()");await wait(500);
 ev("view='pr';render();[18,21,24].forEach(c=>document.querySelector('#p'+c).value=c*1000);savePr()");await wait(600);
 // 1) كتابة غير محفوظة ثم مزامنة خلفية كاملة: يجب ألا تضيع
 ev("view='inv';I_.add=1;render();document.querySelector('#aw').value='7.5';document.querySelector('#an').value='سوار';document.querySelector('#ak').value='24';document.querySelector('#as').value='0'");
 await ev("sync()");await wait(400);
 assert.equal(ev("document.querySelector('#aw').value"),'7.5','weight kept after sync');
 assert.equal(ev("document.querySelector('#an').value"),'سوار');assert.equal(ev("document.querySelector('#ak').value"),'24');assert.equal(ev("document.querySelector('#as').value"),'0');
 // 2) إعادة رسم يدوية (مثل تغيير فلتر) لا تمسح النموذج
 ev("I_.k='';render()");assert.equal(ev("document.querySelector('#aw').value"),'7.5','kept after render');
 // 3) الحقل في وضع التركيز: المزامنة لا تعيد الرسم أصلاً
 ev("window.__n=document.querySelector('#aw');__n.focus()");await ev("sync()");await wait(300);
 assert.ok(ev("document.querySelector('#aw')===window.__n"),'DOM node untouched while typing');
 // 4) الانتقال لصفحة أخرى يبدأ نظيفاً
 ev("view='home';render();view='inv';render()");assert.equal(ev("document.querySelector('#aw').value"),'','fresh on re-entry');
 console.log('KEEP OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
