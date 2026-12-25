// M1.2b-H1b (N4/N7): تاريخ مفرّغ في شاشة الامتثال لا يرسل from=NaN/to=NaN؛ تُحذف الوسيطة فيسري افتراضي الخادم
const http=require('http'),{JSDOM}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const db=await open(':memory:'),srv=http.createServer(createApp(db));await new Promise(r=>srv.listen(0,r));
 const url='http://localhost:'+srv.address().port+'/',seen=[],codes=[];
 const dom=await JSDOM.fromURL(url+'old/',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=async(u,o)=>{const r=await fetch(new URL(u,url),o);if(/^\/(invoices|reports\/large)/.test(u)){seen.push(u);codes.push(r.status)}return r};w.confirm=()=>true;w.print=()=>{}}});
 const w=dom.window,ev=s=>w.eval(s),errs=[];w.addEventListener('error',e=>errs.push(e.message));
 await wait(200);
 ev("AX_.tab='reg';render()");ev("document.querySelector('#rs').value='متجر الاختبار';document.querySelector('#rn').value='المالك';document.querySelector('#rp').value='owner-pass-1';document.querySelector('#rp2').value='owner-pass-1'");
 await ev("registerSubmit()");await wait(500);
 assert.equal(ev("D.auth&&D.auth.user.role"),'owner','register+login');
 const run=async(tab,from,to)=>{seen.length=0;codes.length=0;ev(`view='lg';LG_.tab='${tab}';LG_.from=${JSON.stringify(from)};LG_.to=${JSON.stringify(to)};LG_.rows=null;LG_.large=null;render()`);await ev("lgLoad()");await wait(400);return seen.slice()};
 // حقلا التاريخ مفرّغان: لا NaN في أي طلب، والخادم يجيب 200 بالافتراضي
 for(const[tab,path]of[['sales','/invoices'],['large','/reports/large'],['goaml','/reports/large']]){
  const u=await run(tab,'','');
  assert.ok(u.length>=1,tab+': request sent');
  assert.ok(u.every(x=>!/NaN/.test(x)),tab+': no NaN in '+u.join(' '));
  assert.ok(u.every(x=>x===path),tab+': both params omitted: '+u.join(' '));
  assert.ok(codes.every(c=>c===200),tab+': server default applies (200), got '+codes);
 }
 // "من" مفرّغ و"إلى" صالح: تُرسل "to" وحدها كعدد صحيح
 let u=await run('sales','','2026-01-15');
 assert.ok(u.length===1&&/^\/invoices\?to=\d+$/.test(u[0])&&!/NaN/.test(u[0]),'only valid param sent: '+u);assert.deepEqual(codes,[200]);
 // تاريخان صالحان: يبقى السلوك الحالي (from وto كلاهما عدد صحيح)
 u=await run('sales','2026-01-10','2026-01-15');
 assert.ok(u.length===1&&/^\/invoices\?from=\d+&to=\d+$/.test(u[0]),'both valid params sent: '+u);assert.deepEqual(codes,[200]);
 console.log('JS errors:',errs);assert.equal(errs.length,0);
 console.log('SMOKE9 OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)})
