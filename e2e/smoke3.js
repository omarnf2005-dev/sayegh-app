const http=require('http'),{JSDOM,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const db=await open(':memory:'),srv=http.createServer(createApp(db));await new Promise(r=>srv.listen(0,r));
 const url='http://localhost:'+srv.address().port+'/';
 const mk=async()=>{const errs=[],opened=[],vc=new VirtualConsole();vc.on('jsdomError',e=>{if(!/Not implemented/.test(e.message))errs.push(e.message)});
  const dom=await JSDOM.fromURL(url+'old/',{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,url),o);w.confirm=()=>true;w.print=()=>{};w.open=(u)=>{opened.push(u)};w.prompt=()=>'GA-77'}});
  const w=dom.window;w.addEventListener('error',e=>errs.push(e.message));const ev=s=>w.eval(s);
  return{w,ev,errs,opened,val:(id,v)=>ev(`document.querySelector('#${id}').value=${JSON.stringify(v)}`),sync:async()=>{await ev("sync()");await wait(500)},login:async(s,n,p)=>{ev(`document.querySelector('#ls').value=${JSON.stringify(s)};document.querySelector('#ln').value=${JSON.stringify(n)};document.querySelector('#lp').value=${JSON.stringify(p)}`);await ev("loginSubmit()");await wait(700)}}};
 const O=await mk();await wait(200);
 O.ev("AX_.tab='reg';render()");O.val('rs','متجر المراحل');O.val('rn','المالك');O.val('rp','owner-pass-1');O.val('rp2','owner-pass-1');await O.ev("registerSubmit()");await wait(700);
 // أسعار وأجور وإعدادات (رقم واتساب المدير)
 O.ev("view='pr';render()");O.val('p24',108000);O.val('p21',94500);O.val('p18',81000);O.ev("savePr()");O.ev("setW({value:'15000'},'عراقي محلي',21);setW({value:'35000'},'إماراتي',21)");
 O.ev("view='st';render()");O.val('st_mwa','07709998877');O.val('st_dial','964');O.ev("saveSt2()");await O.sync();
 assert.equal(db.prepare('SELECT manager_wa FROM stores').get().manager_wa,'9647709998877');
 // ===== الزبائن وواتساب =====
 O.ev("view='cu';CU_.add=1;render()");O.val('cun','أحمد علي');O.val('cup','0770 123 4567');O.val('cuo','يفضل إماراتي');O.ev("cuSave()");await O.sync();
 const cu=db.prepare('SELECT * FROM customers').get();assert.equal(cu.phone,'9647701234567','Iraqi number normalized to international');
 const cid=cu.id;
 O.ev(`waSend(cust('${cid}'),'custom','السلام عليكم يا أحمد','')`);await O.sync();
 assert.equal(O.opened.length,1);assert.ok(O.opened[0].startsWith('https://wa.me/9647701234567?text='));assert.ok(decodeURIComponent(O.opened[0]).includes('السلام عليكم يا أحمد'));
 assert.equal(db.prepare("SELECT status FROM wa_queue").get().status,'opened','owner open marks as opened');
 // أمانة مرتبطة بزبون ثم تذكير واتساب بقالب مخصّص
 O.ev("go('st')");O.val('tp_amanat_due','يا {الاسم}: أمانتكم {القطعة} مستحقة {التاريخ} — {المتجر}');O.ev("saveSt2()");
 O.ev("go('am');AM_.open=1;render()");O.val('amcu',cid);O.ev("amFill(document.querySelector('#amcu').value)");O.val('amw','12');O.val('amd',new Date().toISOString().slice(0,10));O.ev("amAdd()");await O.sync();
 assert.equal(db.prepare('SELECT cust_id FROM amanat').get().cust_id,cid);
 O.opened.length=0;const iid=O.ev("D.am[0].item_id");O.ev(`amWa('${iid}')`);await O.sync();
 assert.ok(decodeURIComponent(O.opened[0]).includes('يا أحمد علي: أمانتكم')&&decodeURIComponent(O.opened[0]).includes('متجر المراحل'),'custom template filled');
 // البائع على جهاز آخر: يجهّز رسالة تصل إلى طابور المدير ولا تُفتح عنده
 db.prepare("INSERT INTO users(id,store_id,name,role,salt,hash) SELECT 'sl-1',id,'علي','seller','00','00' FROM stores").run();
 const crypto=require('crypto'),salt='ab'.repeat(16),hash=crypto.scryptSync('seller-pass-1',salt,64).toString('hex');db.prepare("UPDATE users SET salt=?,hash=? WHERE name='علي'").run(salt,hash);
 const S=await mk();await wait(200);await S.login('متجر المراحل','علي','seller-pass-1');assert.equal(S.ev("role()"),'seller');
 S.ev(`waSend(cust('${cid}'),'thanks','شكراً لك من البائع','')`);await S.sync();assert.equal(S.opened.length,0,'seller device never opens WhatsApp itself');
 assert.equal(db.prepare("SELECT status FROM wa_queue WHERE text LIKE 'شكراً لك%'").get().status,'pending');
 await O.sync();assert.equal(O.ev("waPend()"),1,'manager sees pending message');
 O.ev("view='wa';render()");assert.ok(O.ev("document.querySelector('#app').textContent").includes('شكراً لك من البائع'));
 O.opened.length=0;const wid=O.ev("D.wa.find(w=>w.status==='pending').id");O.ev(`waOpen('${wid}')`);await O.sync();O.ev(`waMark('${wid}','sent')`);await O.sync();
 assert.ok(O.opened[0].includes('wa.me/9647701234567'));assert.equal(db.prepare("SELECT status FROM wa_queue WHERE id=?").get(wid).status,'sent');
 for(const v of S.ev("TABS.seller")){S.ev(`view='${v}';render()`)}
 // ===== الورشة =====
 const add=(name,wt,k,o)=>{O.ev("view='inv';I_.add=1;render()");O.val('an',name);O.val('aw',wt);O.val('ak',k);O.val('ao',o);O.ev("addItem()");return O.ev("D.items[0].id")};
 const gold=add('كسر للتصنيع',10,21,'عراقي محلي');await O.sync();
 O.ev("view='wk';render()");await wait(700);O.ev("WK_.ws=1;render()");O.val('ws_n','ورشة النجف');O.val('ws_p','07701112233');O.ev("wsSave()");await O.sync();await wait(2500);
 O.ev("D._t_ops=0;render()");await wait(800);assert.ok(O.ev("D.ops.workshops.length")===1,'workshop listed');
 O.ev("WK_.no=1;WK_.sel={};WK_.sel['"+gold+"']=true;render()");O.val('wo_ex','9.5');O.val('wo_d','سلسلتان');O.ev("woCreate()");await O.sync();await wait(2500);
 assert.equal(db.prepare("SELECT status FROM items WHERE id=?").get(gold).status,'عند الورشة');
 O.ev("D._t_ops=0;render()");await wait(800);const oid=O.ev("D.ops.orders[0].id");
 O.ev(`woRecv('${oid}')`);O.val('rv_n0','سلسلة 1');O.val('rv_w0','9.4');O.val('rv_fee','60000');O.ev("rvCalc()");assert.ok(O.ev("document.querySelector('#rv_sum').textContent").includes('الهدر'));O.ev("rvSubmit()");await O.sync();
 const prod=db.prepare("SELECT cost,status FROM items WHERE name='سلسلة 1'").get();assert.equal(prod.status,'جديد');assert.equal(JSON.parse(prod.cost).src,'workshop');
 assert.equal(db.prepare("SELECT status FROM work_orders").get().status,'received');
 // ===== الموردون والمشتريات =====
 O.ev("view='sp';render()");await wait(700);O.ev("SP_.sup=1;render()");O.val('sp_n','مورد دبي');O.ev("spSave()");await O.sync();await wait(2500);
 O.ev("D._t_ops=0;render()");await wait(800);O.ev("SP_.po=1;render()");O.val('po_c','USD');O.val('po_fx','1310');O.val('po_sh','100000');O.val('po_fe','50000');O.val('pl_w0','50');O.val('pl_p0','70');O.val('pl_o0','إماراتي');O.ev("poSubmit()");await O.sync();await wait(2500);
 assert.equal(db.prepare("SELECT COUNT(*) c FROM purchase_orders").get().c,1);
 O.ev("D._t_ops=0;render()");await wait(800);const pid=O.ev("D.ops.pos[0].id");
 O.ev(`poRecv('${pid}')`);O.val('rc_n0_0','سوار');O.val('rc_w0_0','45');O.ev("document.querySelector('#rc_close').checked=true;rcCalc()");
 assert.ok(O.ev("document.querySelector('#rc_sum').textContent").includes('يتجاوز السماح'),'variance requires confirmation');
 O.ev("rcSubmit()");assert.equal(O.ev("D.outbox.length"),0,'blocked until confirmed');
 O.ev("document.querySelector('#rc_conf').checked=true;document.querySelector('#rc_note').value='المورد أقرّ بالنقص';rcRead();rcSubmit()");await O.sync();
 assert.equal(db.prepare("SELECT status FROM purchase_orders").get().status,'received');
 // ===== التحليلات والتنبؤ وماذا لو والرسوم والشذوذ والمساعد =====
 const now=Date.now(),L=(o,k,w,t,c)=>({item:{name:'ق',w,k,origin:o},gp:94500,metal:Math.round(w*94500),wage:t-Math.round(w*94500)-2000,stamp:2000,total:t,cost:c});
 for(let m=1;m<=8;m++)db.prepare("INSERT INTO invoices(id,store_id,no,type,t,by,lines,total,pay,received,cust_id) SELECT ?,id,?,?,?,?,?,?,?,1,? FROM stores").run('h'+m,'H'+m,'sale',now-m*20*864e5,'المالك',JSON.stringify([L('إماراتي',21,6,640000,550000)]),640000,'cash',cid);
 for(const v of ['an','fc','wi','vz','ao']){O.ev("D._t_an=0;D.an=null;view='"+v+"';render()");await wait(900);O.ev("render()");assert.ok(O.ev("document.querySelector('#app').innerHTML.length")>400,v+' has content');}
 O.ev("view='an';render()");assert.ok(O.ev("document.querySelector('#app').textContent").includes('تقرير الشراء الأسبوعي'));
 O.opened.length=0;O.ev("sendWeekly()");assert.ok(O.opened[0].startsWith('https://wa.me/9647709998877?text='),'weekly report goes to the manager number');assert.ok(decodeURIComponent(O.opened[0]).includes('تقرير الشراء الأسبوعي'));
 O.ev("view='wi';WI_.sc='wage';render()");assert.ok(O.ev("document.querySelector('#wi_r').textContent").includes('الإيراد'));
 O.ev("WI_.sc='stop';render()");O.ev("WI_.sc='scrap';render()");
 O.ev("view='ai';render();document.querySelector('#ai_q').value='كم بعت من الإماراتي هذا الشهر؟'");await O.ev("aiAsk()");await wait(500);assert.ok(O.ev("document.querySelector('#app').textContent").match(/بعت [\d.]+ غرام|لم أفهم/));
 // ===== الامتثال وAPI والاستيراد والفروع والعملة والأرقام =====
 for(const t of ['sales','purch','large','goaml','archive','pos']){O.ev(`view='lg';LG_.tab='${t}';LG_.rows=null;LG_.large=null;LG_.arch=null;render()`);await wait(700);assert.ok(O.ev("document.querySelector('#app').innerHTML.length")>200,'lg '+t)}
 O.ev("view='api';render()");await wait(500);O.val('ak_n','محاسبة');await O.ev("akNew()");await wait(500);assert.ok(O.ev("document.querySelector('#mo').textContent").includes('dhs_live_'));O.ev("closeM()");assert.equal(db.prepare("SELECT COUNT(*) c FROM api_keys").get().c,1);
 const rows=O.ev("csvParse('الاسم,الوزن,العيار,المنشأ,موسوم,باركود\\nخاتم,5.3,21,إماراتي,نعم,\\n\"سلسلة, ذهب\",6,18,تركي,لا,B1\\n')");assert.equal(rows.length,3);assert.equal(rows[2][0],'سلسلة, ذهب');
 O.ev("IM_.inv={rows:[{id:'imp-item-0001',name:'مستورد',w:3,k:21,origin:'إماراتي',stamped:true}],errs:[]};view='imp';render();imGo('inv')");await O.sync();assert.equal(db.prepare("SELECT name FROM items WHERE id='imp-item-0001'").get().name,'مستورد');
 O.ev("view='br';render();BR_.add=1;render()");O.val('bri','basra');O.val('brn','فرع البصرة');O.ev("brSave()");await O.sync();assert.equal(db.prepare("SELECT name FROM branches WHERE id='basra'").get().name,'فرع البصرة');
 O.ev("render()");assert.ok(O.ev("document.querySelector('#brs').style.display")==='','branch selector appears for owner');
 O.ev("D.st.currency='د.إ';D.dig=1;view='home';render()");await wait(100);const txt=O.ev("document.querySelector('#app').textContent");assert.ok(/[٠-٩]/.test(txt),'hindi digits');assert.ok(!txt.includes('د.ع'),'currency label replaced');
 O.ev("D.dig=0;D.st.currency='د.ع';render()");
 for(const v of O.ev("TABS.owner")){O.ev(`view='${v}';render()`)}

 // ===== مصدر الأسعار التلقائي IQWealth (خادم وهمي) =====
 const mockSrv=http.createServer((rq,rs)=>{if(rq.headers.authorization!=='Bearer iqw_UITESTKEY12345'){rs.writeHead(401);return rs.end('{}')}rs.writeHead(200,{'content-type':'application/json'});rs.end(JSON.stringify({data:{unit:'IQD and USD',gramByCarat:[{karat:24,iqd:109000,mithqalIqd:545000},{karat:22,iqd:100000},{karat:21,iqd:95000,mithqalIqd:475000},{karat:18,iqd:82000},{karat:14,iqd:64000}],previous:{date:'2026-11-13',gramByCarat:[{karat:24,iqd:1}]}},asOf:'2026-11-14T10:00:00Z',attribution:'البيانات من IQWealth'}))});
 await new Promise(r=>mockSrv.listen(0,r));process.env.IQW_BASE='http://localhost:'+mockSrv.address().port+'/api/v1';process.env.DATA_KEY='e2e-data-key-1234567890';
 O.ev("view='pr';render()");assert.ok(O.ev("document.querySelector('#app').textContent").includes('مصدر الأسعار'));
 O.val('iq_src','iqwealth');O.val('iq_key','');await O.ev("iqwTest()");await wait(500);assert.ok(O.ev("document.querySelector('#mo').textContent").includes('أدخل مفتاح'),'test without key is refused locally');O.ev("closeM()");
 O.val('iq_key','iqw_WRONGKEY00000');await O.ev("iqwTest()");await wait(500);assert.ok(O.ev("document.querySelector('#mo').textContent").includes('مرفوض'));O.ev("closeM()");
 O.val('iq_key','iqw_UITESTKEY12345');await O.ev("iqwTest()");await wait(500);const tm_=O.ev("document.querySelector('#mo').textContent");assert.ok(tm_.includes('109,000')&&tm_.includes('gramByCarat')&&tm_.includes('64,000'),'shows parsed prices and matched keys');O.ev("closeM()");
 O.val('iq_key','iqw_UITESTKEY12345');O.ev("document.querySelector('#iq_ack').checked=false");await O.ev("iqwSave()");await wait(500);assert.equal(db.prepare('SELECT price_source FROM stores').get().price_source,'manual','not enabled without the acknowledgement');
 O.val('iq_src','iqwealth');O.val('iq_key','iqw_UITESTKEY12345');O.ev("document.querySelector('#iq_ack').checked=true");await O.ev("iqwSave()");await wait(1500);
 assert.equal(db.prepare('SELECT price_source FROM stores').get().price_source,'iqwealth');assert.ok(db.prepare("SELECT COUNT(*) c FROM price_history WHERE source='api'").get().c>=4,'prices applied by the API source');
 assert.equal(O.ev("D.prices[21]"),95000);assert.equal(O.ev("D.st.iqw_has_key"),true);assert.ok(!JSON.stringify(O.ev("D.st")).includes('UITESTKEY'),'key never reaches the browser');
 O.ev("view='home';render()");assert.ok(O.ev("document.querySelector('#app').textContent").includes('IQWealth'),'attribution shown');
 mockSrv.close();
 await wait(800);
 console.log('JS errors:',O.errs,S.errs);assert.equal(O.errs.length+S.errs.length,0);
 console.log('SMOKE3 OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
