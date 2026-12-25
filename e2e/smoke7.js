// موافقة الشروط والخصوصية عند التسجيل من واجهة المحل
const http=require('http'),crypto=require('crypto'),{JSDOM,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const db=await open(':memory:'),srv=http.createServer(createApp(db));await new Promise(r=>srv.listen(0,r));const url='http://localhost:'+srv.address().port+'/';
 const doc=(kind,title,body)=>db.prepare("INSERT INTO legal_documents(id,kind,version,title,body,status,requires_reacceptance,published_at,created_by,created_at) VALUES(?,?,1,?,?,'published',0,?,?,?)").run(crypto.randomUUID(),kind,title,body,Date.now(),'t',Date.now());
 doc('terms','شروط الاستخدام','**البند 1:** يلتزم المشترك بالنظام.\n- نقطة أولى\n- نقطة ثانية\nمدة التجربة {trial_days} يوماً.');doc('privacy','سياسة الخصوصية','نحمي بياناتك ولا نشاركها مع أي طرف ثالث أبداً.');
 const errs=[],vc=new VirtualConsole();vc.on('jsdomError',e=>{if(!/Not implemented/.test(e.message))errs.push(e.message)});
 const dom=await JSDOM.fromURL(url+'old/',{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){w.confirm=()=>true;w.fetch=(u,o)=>fetch(new URL(u,url),o)}});
 const w=dom.window,ev=s=>w.eval(s),val=(id,v)=>ev(`document.querySelector('#${id}').value=${JSON.stringify(v)}`),txt=s=>ev(`document.querySelector('${s}').textContent`);await wait(500);
 ev("AX_.tab='reg';render()");await wait(700);assert.ok(ev("!!document.querySelector('#rlegal')"),'consent checkbox shown');assert.ok(txt('#app').includes('شروط الاستخدام')&&txt('#app').includes('سياسة الخصوصية'));
 await ev("showLegal('terms')");await wait(600);const m=txt('#mo');assert.ok(m.includes('البند 1')&&m.includes('مدة التجربة 14 يوماً'),'terms text rendered with variables');assert.ok(ev("document.querySelector('#mo b')")!==null,'bold rendered');ev("closeM()");
 val('rs','محل الموافقة');val('rn','المالك');val('rp','password-1');val('rp2','password-1');await ev("registerSubmit()");await wait(500);
 assert.ok(txt('#lerr').includes('يجب الموافقة'),'blocked without consent');assert.equal(db.prepare('SELECT COUNT(*) c FROM stores').get().c,0);
 ev("document.querySelector('#rlegal').checked=true");await ev("registerSubmit()");await wait(1300);
 assert.ok(ev("!!D.auth"),'registered after consent');const sid=db.prepare('SELECT id FROM stores').get().id;assert.deepEqual(db.prepare('SELECT kind,version FROM legal_acceptances WHERE store_id=? ORDER BY kind').all(sid).map(a=>[a.kind,a.version]),[['privacy',1],['terms',1]]);
 console.log('JS errors:',errs);assert.equal(errs.length,0);console.log('SMOKE7 OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
