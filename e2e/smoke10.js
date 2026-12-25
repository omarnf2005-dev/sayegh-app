// M1.6.12 (PERF-6): القوائم المحدودة في واجهة المتجر تقرأ x-next-cursor وتعرض «عرض المزيد»، والزر يضيف الصفحة التالية
// (مفاتيح API، والتعارضات، والمستخدمون، والورش والموردون في نظرة التشغيل)، ولا زر في آخر صفحة
const http=require('http'),crypto=require('crypto'),{JSDOM}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const db=await open(':memory:'),srv=http.createServer(createApp(db));await new Promise(r=>srv.listen(0,r));
 const url='http://localhost:'+srv.address().port+'/';
 const dom=await JSDOM.fromURL(url+'old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,url),o);w.confirm=()=>true;w.print=()=>{}}});
 const w=dom.window,ev=s=>w.eval(s),errs=[];w.addEventListener('error',e=>errs.push(e.message));
 await wait(200);
 ev("AX_.tab='reg';render()");ev("document.querySelector('#rs').value='متجر الصفحات';document.querySelector('#rn').value='المالك';document.querySelector('#rp').value='owner-pass-1';document.querySelector('#rp2').value='owner-pass-1'");
 await ev("registerSubmit()");await wait(500);
 assert.equal(ev("D.auth&&D.auth.user.role"),'owner','register+login');
 const store=ev('D.auth.store_id'),hex=()=>crypto.randomBytes(16).toString('hex');
 const seed=(sql,n,args)=>{const st=db.prepare(sql);db.exec('BEGIN');for(let i=0;i<n;i++)st.run(...args(i));db.exec('COMMIT')};
 seed('INSERT INTO api_keys(id,store_id,name,prefix,key_hash,created_at) VALUES(?,?,?,?,?,?)',201,(i)=>['k'+i,store,'مفتاح '+i,'dhs_live_'+i,hex(),1000+i]);
 seed("INSERT INTO conflicts(store_id,op_id,reason,op,status,t) VALUES(?,?,'سبب',?,'open',1)",501,(i)=>[store,'op'+i,JSON.stringify({type:'sale'})]);
 seed("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES(?,?,?,'seller','00','00')",500,(i)=>['u'+i,store,'بائع '+i]);
 seed('INSERT INTO workshops(id,store_id,name,token) VALUES(?,?,?,?)',501,(i)=>['ws'+i,store,'ورشة '+String(i).padStart(3,'0'),hex()]);
 const more=()=>[...w.document.querySelectorAll('button')].filter(b=>b.textContent==='عرض المزيد').length;
 // مفاتيح API: 200 ثم «عرض المزيد» يضيف الأخير
 ev("view='api';render()");await wait(600);ev('render()');
 assert.equal(ev("D.apik.rows.length"),200,'first page of keys');assert.ok(ev("!!D._n_apik"),'cursor kept');assert.equal(more(),1,'a «عرض المزيد» button');
 await ev("moreOf('apik','/apikeys',['rows'])");
 assert.equal(ev("D.apik.rows.length"),201);assert.equal(ev("new Set(D.apik.rows.map(r=>r.id)).size"),201,'no key twice');assert.equal(ev("D._n_apik"),null);assert.equal(more(),0,'no button on the last page');
 // التعارضات: 500 ثم الصفحة التالية
 await ev("refresh()");assert.equal(ev("D.cf.length"),500);assert.ok(ev("!!D._n_cf"));
 await ev("moreCf()");assert.equal(ev("D.cf.length"),501);assert.equal(ev("D._n_cf"),null);
 // المستخدمون: المالك و500 بائع في صفحتين
 await ev("loadUs()");assert.equal(ev("US_.length"),500);assert.ok(ev("!!US_n"));
 await ev("loadUs(US_n)");assert.equal(ev("US_.length"),501);assert.equal(ev("new Set(US_.map(u=>u.id)).size"),501);assert.equal(ev("US_n"),null);
 // الورش في نظرة التشغيل: 500 ثم «عرض المزيد»
 ev("view='wk';render()");await wait(800);ev('render()');
 assert.equal(ev("D.ops.workshops.length"),500);assert.equal(more(),1);
 await ev("moreOf('ops','/ops/overview',['workshops','suppliers'])");
 assert.equal(ev("D.ops.workshops.length"),501);assert.equal(ev("D._n_ops"),null);assert.equal(more(),0);
 console.log('JS errors:',errs);assert.equal(errs.length,0);
 console.log('SMOKE10 OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)})
