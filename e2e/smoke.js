const http=require('http'),{JSDOM}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const db=await open(':memory:'),srv=http.createServer(createApp(db));await new Promise(r=>srv.listen(0,r));
 const url='http://localhost:'+srv.address().port+'/';
 const dom=await JSDOM.fromURL(url+'old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,url),o);w.confirm=()=>true;w.print=()=>{}}});
 const w=dom.window,ev=s=>w.eval(s),errs=[];w.addEventListener('error',e=>errs.push(e.message));
 await wait(200);
 ev("AX_.tab='reg';render()");ev("document.querySelector('#rs').value='متجر الاختبار';document.querySelector('#rn').value='المالك';document.querySelector('#rp').value='owner-pass-1';document.querySelector('#rp2').value='owner-pass-1'");
 await ev("registerSubmit()");await wait(500);
 assert.equal(ev("D.auth&&D.auth.user.role"),'owner','register+login');
 // أسعار وأجور
 ev("view='pr';render();[18,21,24].forEach((c,i)=>document.querySelector('#p'+c).value=[81000,94500,108000][i]);savePr()");
 ev("setW({value:'15000'},'عراقي محلي',21)");await wait(700);
 assert.equal(ev("D.outbox.length"),0,'outbox drained');
 // 24/21/18 إلزامية: ترك عيار 24 فارغاً يُرفض محلياً، وعيار 22 اختياري
 ev("view='pr';render();document.querySelector('#p24').value='';savePr()");assert.equal(ev("D.outbox.length"),0,'required price enforced');
 ev("view='pr';render();document.querySelector('#p24').value='108000';document.querySelector('#p22').value='99000';savePr()");await wait(700);
 assert.equal(ev("D.prices[22]"),99000,'optional carat price saved');assert.equal(ev("D.outbox.length"),0);
 // إضافة قطعة وبيعها
 ev("view='inv';I_.add=1;render();document.querySelector('#aw').value='5';document.querySelector('#ao').value='عراقي محلي';addItem()");
 const id=ev("D.items[0].id");await wait(600);
 ev(`pick('${id}');P_.ok=1;sell()`);await wait(700);
 let inv=db.prepare('SELECT no,total,pay FROM invoices').all();
 console.log('server invoices:',inv);assert.equal(inv.length,1);
 assert.equal(inv[0].total,Math.round(5*94500)+Math.round(15000*5/5)+2000,'server price');
 assert.ok(ev("D.invS[0].no")==='S-00001','local invoice numbered after sync');
 // أوفلاين: استبدال بعقدين ثم مزامنة
 ev("toggleSim()");
 ev("view='inv';I_.add=1;render();document.querySelector('#aw').value='6';document.querySelector('#ao').value='عراقي محلي';addItem()");
 const id2=ev("D.items[0].id");
 ev("view='ex';render();document.querySelector('#xw').value='3.2';document.querySelector('#xg').value='88000';exBuy()");
 ev(`pick('${id2}');P_.ok=1;sell()`);await wait(300);
 assert.equal(ev("D.outbox.length"),3,'3 ops queued offline');
 assert.equal(db.prepare('SELECT COUNT(*) c FROM invoices').get().c,1,'nothing reached server offline');
 ev("toggleSim()");await wait(1200);
 assert.equal(ev("D.outbox.length"),0,'synced');
 const all=db.prepare('SELECT no,type,total,ex_ref FROM invoices ORDER BY t').all();console.log(all);
 assert.equal(all.length,3);assert.equal(all[2].ex_ref,all[1].no,'exchange linked: KS then sale');
 assert.equal(ev("D.rej.length"),0,'no rejections');
 console.log('JS errors:',errs);assert.equal(errs.length,0);
 console.log('SMOKE OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
