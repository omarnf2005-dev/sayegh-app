const http=require('http'),{JSDOM}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const db=await open(':memory:'),srv=http.createServer(createApp(db));await new Promise(r=>srv.listen(0,r));
 const url='http://localhost:'+srv.address().port+'/';
 const dom=await JSDOM.fromURL(url+'old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,url),o);w.confirm=()=>true;w.print=()=>{}}});
 const w=dom.window,ev=s=>w.eval(s),errs=[];w.addEventListener('error',e=>errs.push(e.message));
 const val=(id,v)=>ev(`document.querySelector('#${id}').value=${JSON.stringify(v)}`),sync=async()=>{await ev("sync()");await wait(500)};
 await wait(200);
 ev("AX_.tab='reg';render()");val('rs','متجر شامل');val('rn','المالك');val('rp','owner-pass-1');val('rp2','owner-pass-1');await ev("registerSubmit()");await wait(600);
 assert.equal(ev("role()"),'owner');
 // أسعار (24/21/18 + 22 اختياري) وأجور
 ev("view='pr';render()");val('p24',108000);val('p21',94500);val('p18',81000);val('p22',99000);ev("savePr()");
 ev("setW({value:'15000'},'عراقي محلي',21);setW({value:'37000'},'إماراتي',22)");await sync();
 assert.equal(ev("D.outbox.length"),0);
 // إضافة قطعتين، إحداهما عيار 22
 const add=(name,wt,k,o)=>{ev("view='inv';I_.add=1;render()");val('an',name);val('aw',wt);val('ak',k);val('ao',o);ev("addItem()");return ev("D.items[0].id")};
 const a=add('خاتم',5,21,'عراقي محلي'),b=add('سوار',8.4,22,'إماراتي');await sync();
 // سلة بقطعتين = فاتورة واحدة بسطرين
 ev(`pick('${a}');pick('${b}');P_.ok=1;sell()`);await sync();
 const inv=db.prepare("SELECT no,total,lines FROM invoices WHERE type='sale'").all();assert.equal(inv.length,1);assert.equal(JSON.parse(inv[0].lines).length,2,'two-line invoice');
 assert.equal(inv[0].total,Math.round(5*94500)+Math.round(15000)+2000+Math.round(8.4*99000)+Math.round(37000*8.4/5)+2000,'cart total');
 assert.ok(JSON.parse(inv[0].lines).every(l=>l.gp_t>0),'price date stored');
 // أمانة بتوقيع (jsdom بلا canvas: بلا توقيع) ثم منع بيعها وتسجيل المحاولة
 ev("go('am');AM_.open=1;render()");val('amc','أحمد');val('amw','12');ev("amAdd()");await sync();
 assert.equal(ev("D.am.length"),1);const amId=ev("D.am[0].item_id");
 const c=add('قلادة',3,21,'عراقي محلي');
 ev(`pick('${amId}')`);       // قطعة أمانة → محاولة ممنوعة
 ev("view='pos';render();later()");   // لاحقاً → محاولة
 ev(`pick('${c}')`);ev("cancelSale()");  // إلغاء قبل القبض → عملية غير مؤكدة
 ev("view='ex';render()");val('xw','3.2');ev("xp();document.querySelector('#xc').checked=true;document.querySelector('#xb').disabled=false;exBuy()");
 const ksId=ev("D.items.find(i=>i.origin==='كسر').id");ev("document.querySelector('#mo').innerHTML=''");
 ev(`pick('${ksId}')`);       // كسر داخل فاتورة بيع → محاولة (mixed)
 await sync();
 const types=db.prepare("SELECT type,det FROM audit").all();
 assert.ok(types.filter(t=>t.type==='محاولة منع').length>=3,'3 blocked attempts logged server-side');
 assert.ok(types.some(t=>t.type==='محاولة منع'&&t.det.includes('كسر مع جديد')),'mixed attempt');
 assert.ok(types.some(t=>t.type==='قبض غير مؤكد'),'abandoned logged');
 // حالة + حجز
 ev(`itemModal('${c}')`);val('hn','سعد');ev(`setSt('${c}','محجوزة',document.querySelector('#hn').value)`);await sync();
 assert.equal(db.prepare("SELECT status FROM items WHERE id=?").get(c).status,'محجوزة');
 // إعدادات + تعطيل منشأ
 ev("go('st')");val('st_stamp',3000);val('st_aml',5000);val('st_rate',1400);val('st_scrap',90);val('st_mwa','07709998877');ev("document.querySelector('#st_aml_on').checked=true");ev("saveSt2()");ev("go('pr');togO('هندي',false)");await sync();
 const st=db.prepare("SELECT stamp_fee,aml_usd,usd_rate,scrap_pct FROM stores").get();assert.deepEqual({...st},{stamp_fee:3000,aml_usd:5000,usd_rate:1400,scrap_pct:90});assert.equal(db.prepare('SELECT manager_wa FROM stores').get().manager_wa,'9647709998877','manager WhatsApp normalized');
 assert.equal(db.prepare('SELECT aml_enforce FROM stores').get().aml_enforce,1,'owner toggle saves aml_enforce');
 assert.equal(db.prepare("SELECT active FROM origins WHERE name='هندي'").get().active,0);
 assert.ok(!ev("actOrg()").includes('هندي'),'disabled origin hidden from add form');
 // تسليم الأمانة
 ev(`amRet('${amId}')`);await sync();assert.equal(db.prepare("SELECT status FROM items WHERE id=?").get(amId).status,'مُسلَّمة');
 // كل الشاشات للمالك بلا أخطاء + محتوى الخزينة والمخطط والمزامنة
 for(const v of ev("TABS.owner")){ev(`view='${v}';render()`);assert.ok(ev("document.querySelector('#app').innerHTML.length")>50,v+' renders')}
 ev("view='tr';render()");assert.ok(ev("document.querySelector('#app').textContent").includes('حسب المنشأ'),'treasury breakdown');
 ev("view='pr';render()");assert.ok(ev("document.querySelector('#app').innerHTML").includes('آخر 7 أيام'));
 ev("view='rv';render()");assert.ok(ev("D.sl.length")>5,'sync log kept');
 ev("view='rp';render()");assert.ok(ev("document.querySelector('#app').textContent").includes('محاولات العمليات المشبوهة'));
 // الأرقام الهندية
 ev("toggleDig()");await wait(50);assert.ok(/[٠-٩]/.test(ev("document.querySelector('#app').textContent")),'arabic digits on');
 ev("toggleDig()");await wait(50);assert.ok(!/[٠-٩]/.test(ev("document.querySelector('#app').textContent")),'arabic digits off');
 // البائع: حساب جديد، شاشات محدودة، لا خزينة
 const sid=ev("D.sid"),tok=ev("D.auth.token");
 await fetch(url+'users',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+tok},body:JSON.stringify({name:'علي',role:'seller',password:'seller-pass-1'})});
 ev("logout()");ev("AX_.tab='in';render()");val('ls','متجر شامل');val('ln','علي');val('lp','seller-pass-1');await ev("loginSubmit()");await wait(700);
 assert.equal(ev("role()"),'seller');assert.deepEqual(ev("TABS.seller"),['home','pos','ex','iv','inv','am','cu','rv']);
 ev("go('pr')");assert.equal(ev("view"),'home','seller cannot open prices');
 assert.ok(!ev("document.querySelector('#app').textContent").includes('قيمة الخزينة'),'no treasury for seller');
 for(const v of ev("TABS.seller")){ev(`view='${v}';render()`);assert.ok(ev("document.querySelector('#app').innerHTML.length")>50,v)}
 console.log('JS errors:',errs);assert.equal(errs.length,0);
 console.log('SMOKE2 OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
