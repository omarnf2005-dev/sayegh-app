// بعد إغلاق M3.9 (اقتراح وافق عليه المنسّق): الشاشات الأربع الأثقل أجزاء تُحمَّل عند فتحها. يثبت على بناء الإنتاج نفسه (web/dist/، يبنيه
// npm run build:web): أن التحليلات والتقارير والموردين والورشة خارج الجزء الرئيسي في أجزاء يذكرها manifest البناء، وأن /sw.js يخزّن كل
// جزء منها عند التثبيت فتفتح دون اتصال، وأن الجزء الرئيسي لا يحمل نصوص هذه الشاشات. وتشغيل الشاشات نفسها في ملفات e2e الخاصة بها.
const http=require('http'),fs=require('fs'),path=require('path'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const DIST=path.join(__dirname,'..','web','dist');
(async()=>{
 if(!fs.existsSync(path.join(DIST,'.vite','manifest.json')))throw new Error('لا بناء في web/dist/: شغّل npm run build:web أولاً');
 const m=JSON.parse(fs.readFileSync(path.join(DIST,'.vite','manifest.json'),'utf8')),main=m['index.html'];
 assert.ok(main&&main.isEntry,'the main entry');
 // L.12.5: نقطة الدخول تضبط اللغة ثم تحمّل الواجهة (src/boot.tsx)، فالجزء الرئيسي هو الاثنان معاً
 const boot=m['src/boot.tsx'];assert.ok(boot&&boot.isDynamicEntry&&(main.dynamicImports||[]).includes('src/boot.tsx'),'the interface loads after the language');
 const read=f=>fs.readFileSync(path.join(DIST,f),'utf8'),mainJs=read(main.file)+read(boot.file);
 const parts={Analytics:'إرسال إلى واتساب المدير',Reports:'مطابقة الصندوق للفترة',Suppliers:'الوزن بالميزان (غ)',Workshop:'قيمة الذهب الداخل (بسعر الإرسال)'};
 // كل ملف في البناء ما عدا الرئيسي، وما يصله كل جزء بـ imports
 const others=Object.entries(m).filter(([k])=>k!=='index.html');
 for(const [name,text] of Object.entries(parts)){
  assert.ok(!mainJs.includes(text),name+': not in the main part');
  const holder=others.find(([k,e])=>k!=='src/boot.tsx'&&read(e.file).includes(text));
  assert.ok(holder,name+': in a part of its own');
  const [key]=holder;assert.ok([main,boot].some(e=>(e.dynamicImports||[]).includes(key))||others.some(([,e])=>e.isDynamicEntry&&(e.imports||[]).includes(key)),name+': loaded when opened ('+key+')');
 }
 const srv=http.createServer(createApp(await open(':memory:'),{webDir:DIST}));await new Promise(r=>srv.listen(0,r));
 const base='http://localhost:'+srv.address().port,swText=await (await fetch(base+'/sw.js')).text();
 const shell=JSON.parse(swText.match(/SHELL = (\[[^\]]*\])/)[1]);
 for(const [,e] of Object.entries(m))if(/\.(js|css)$/.test(e.file)){assert.ok(shell.includes('/app/'+e.file),'stored at install: '+e.file);assert.equal((await fetch(base+'/app/'+e.file)).status,200,e.file)}
 assert.ok(Object.values(m).filter(e=>e.isDynamicEntry).length>=4,'the parts are dynamic entries');
 // L.12.0: القاموس الكردي جزء يُحمَّل عند الطلب، لا في الرئيسي
 assert.ok((main.dynamicImports||[]).includes('src/i18n/ckb.ts'),'the Kurdish catalogue is loaded on demand');
 srv.close();console.log('app-lazy OK');process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
