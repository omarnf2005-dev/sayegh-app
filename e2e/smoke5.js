// اختبار الواجهة: الدخول/التسجيل، تأكيد كلمة المرور، العمليات المعلّقة، فحص الاتصال الحقيقي، وGoogle
const http=require('http'),crypto=require('crypto'),{JSDOM,VirtualConsole}=require('jsdom'),assert=require('assert');
const {open}=require('../db'),{createApp}=require('../server');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const CLIENT='e2e-client.apps.googleusercontent.com';
const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'k1',alg:'RS256',use:'sig'};
const b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const tok=(c={})=>{const n=Math.floor(Date.now()/1000),h=b64({alg:'RS256',kid:'k1'}),p=b64({iss:'https://accounts.google.com',aud:CLIENT,sub:'g-e2e',email:'e2e@example.com',email_verified:true,name:'عمر',iat:n,exp:n+3600,...c});return h+'.'+p+'.'+crypto.sign('RSA-SHA256',Buffer.from(h+'.'+p),privateKey).toString('base64url')};
(async()=>{
 const db=await open(':memory:'),srv=http.createServer(createApp(db,{googleClientId:CLIENT,googleFetch:async()=>({ok:true,headers:new Headers(),json:async()=>({keys:[jwk]})})}));
 await new Promise(r=>srv.listen(0,r));const url='http://localhost:'+srv.address().port+'/';
 let down=false;const errs=[],vc=new VirtualConsole();vc.on('jsdomError',e=>{if(!/Not implemented/.test(e.message))errs.push(e.message)});
 const dom=await JSDOM.fromURL(url+'old/',{runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){w.confirm=()=>true;w.fetch=async(u,o)=>{if(down)throw new TypeError('fetch failed');return fetch(new URL(u,url),o)}}});
 const w=dom.window,ev=s=>w.eval(s),val=(id,v)=>ev(`document.querySelector('#${id}').value=${JSON.stringify(v)}`),txt=s=>ev(`document.querySelector('${s}').textContent`);
 const reg=async(s,n,p,p2)=>{ev("AX_.tab='reg';render()");val('rs',s);val('rn',n);val('rp',p);val('rp2',p2===undefined?p:p2);await ev("registerSubmit()")};
 const login=async(s,n,p)=>{ev("AX_.tab='in';render()");val('ls',s);val('ln',n);val('lp',p);await ev("loginSubmit()")};
 await wait(400);
 // أ) التسجيل: تأكيد كلمة المرور
 ev("AX_.tab='reg';render()");val('rp','password-1');val('rp2','password-2');ev("regLive()");assert.ok(txt('#rpc').includes('غير متطابقتين'),'live mismatch hint');
 await reg('متجر الاختبار','المالك','password-1','password-2');assert.ok(txt('#lerr').includes('تأكيد كلمة المرور'));assert.equal(db.prepare('SELECT COUNT(*) c FROM stores').get().c,0,'mismatch never reaches the server');
 await reg('متجر الاختبار','المالك','short','short');assert.ok(txt('#lerr').includes('8 أحرف'));
 await reg('متجر الاختبار','المالك','password-1');await wait(1200);
 assert.equal(db.prepare('SELECT COUNT(*) c FROM stores').get().c,1);assert.ok(ev("!!D.auth"),'registered and logged in');const s1=ev("D.auth.store_id");
 // ب) اسم المتجر المكرر مرفوض بوضوح
 ev("logout()");await reg('متجر الاختبار','آخر','password-1');await wait(600);assert.ok(txt('#lerr').includes('مستخدم'),'duplicate store name');assert.ok(ev("!D.auth"));
 // ج) الدخول بزر «تسجيل الدخول»، بما فيه أسماء متاجر مكررة قديمة
 await login('متجر الاختبار','المالك','password-1');await wait(1000);assert.equal(ev("D.auth&&D.auth.store_id"),s1,'login button works');ev("logout()");
 await login('متجر الاختبار','المالك','wrong-password');await wait(500);assert.ok(txt('#lerr').includes('غير صحيحة'),'clear error');
 const mk=(id,pw)=>{const salt=crypto.randomBytes(16).toString('hex');db.prepare("INSERT INTO stores(id,name,created_at) VALUES(?,?,?)").run(id,'متجر مكرر',Date.now());
  db.prepare("INSERT INTO users(id,store_id,name,role,salt,hash) VALUES(?,?,?,?,?,?)").run('u-'+id,id,'مدير','owner',salt,crypto.scryptSync(pw,salt,64).toString('hex'));
  db.prepare("INSERT INTO branches(id,store_id,name,active) VALUES('main',?,'الفرع الرئيسي',1)").run(id)};
 mk('dup-a','pass-of-store-a');mk('dup-b','pass-of-store-b');mk('dup-c','same-password-1');mk('dup-d','same-password-1');
 await login('متجر مكرر','مدير','pass-of-store-b');await wait(1200);assert.equal(ev("D.auth&&D.auth.store_id"),'dup-b','duplicate names resolved by password');ev("logout()");
 await login('متجر مكرر','مدير','same-password-1');await wait(600);assert.ok(ev("document.querySelector('#mo').textContent").includes('اختر المتجر'),'choice shown');
 ev("closeM();_pick('dup-d')");await wait(1200);assert.equal(ev("D.auth&&D.auth.store_id"),'dup-d');ev("logout()");
 // د) عمليات معلّقة لمتجر آخر لا تمنع الدخول، وتُرسل عند العودة، ويمكن حذفها
 await login('متجر الاختبار','المالك','password-1');await wait(1000);
 ev("sim=true;updNet()");ev("enq('price.set',{prices:{18:80000,21:90000,24:100000}},'t')");await wait(300);assert.equal(ev("mine().length"),1);assert.ok(txt('#net').includes('بانتظار'),'pending shown');
 ev("logout()");assert.ok(txt('#app').includes('عملية معلّقة'),'login screen shows pending ops');ev("sim=false;updNet()");
 await login('متجر مكرر','مدير','pass-of-store-a');await wait(1200);assert.equal(ev("D.auth&&D.auth.store_id"),'dup-a','pending ops of another store do not block login');assert.equal(ev("parked().length"),1);assert.equal(ev("mine().length"),0);
 ev("logout()");await login('متجر الاختبار','المالك','password-1');await wait(2200);
 assert.equal(ev("D.outbox.length"),0,'parked ops flushed after returning to their store');assert.ok(db.prepare("SELECT COUNT(*) c FROM price_history WHERE store_id=?").get(s1).c>=3);
 ev("sim=true");ev("enq('price.set',{prices:{18:81000,21:91000,24:101000}},'t')");ev("sim=false;logout()");assert.equal(ev("D.outbox.length"),1);ev("discardPending()");assert.equal(ev("D.outbox.length"),0,'pending ops can be discarded');
 // هـ) الاتصال: فحص حقيقي للخادم، تعافٍ تلقائي، والزر لا يعلق على الأحمر
 await login('متجر الاختبار','المالك','password-1');await wait(1000);
 down=true;await ev("checkNet()");assert.ok(ev("document.querySelector('#net').className").includes('off'),'red when server unreachable');assert.ok(txt('#net').includes('أوفلاين'));
 ev("enq('price.set',{prices:{18:82000,21:92000,24:102000}},'t')");assert.equal(ev("mine().length"),1);
 await ev("netClick()");assert.ok(ev("document.querySelector('#net').className").includes('off'),'still down');
 down=false;await ev("netClick()");await wait(1800);assert.ok(!ev("document.querySelector('#net').className").includes('off'),'green after reconnect');assert.equal(ev("D.outbox.length"),0,'pending ops synced');assert.equal(db.prepare("SELECT price FROM price_history WHERE store_id=? AND k=21 ORDER BY t DESC,id DESC LIMIT 1").get(s1).price,92000);
 down=true;await ev("checkNet()");down=false;await wait(9500);assert.ok(ev("online"),'auto recovery within seconds without clicking');
 ev("toggleSim()");assert.ok(txt('#net').includes('محاكاة'));await ev("netClick()");await wait(500);assert.ok(!ev("sim")&&!ev("document.querySelector('#net').className").includes('off'),'clicking the pill during simulation stops it and reconnects');
 // و) Google
 ev("logout()");await wait(500);assert.equal(ev("AX_.gcfg&&AX_.gcfg.google_client_id"),CLIENT);assert.ok(ev("!!document.querySelector('#g_btn')"),'google button container');
 ev("AX_.tab='reg';G_MODE='reg';render()");val('rs','متجر قوقل');await ev(`googleCb({credential:'${tok()}'})`);await wait(1200);
 assert.ok(ev("!!D.auth"));assert.equal(db.prepare("SELECT name FROM stores WHERE id=?").get(ev("D.auth.store_id")).name,'متجر قوقل');assert.ok(ev("D.me.google")&&!ev("D.me.has_pw"));
 ev("view='st';render()");assert.ok(txt('#app').includes('مرتبط')&&txt('#app').includes('تعيين كلمة مرور'));
 ev("pwModal()");assert.ok(!ev("!!document.querySelector('#pw0')"),'no old password field for Google accounts');val('pw1','google-pw-123');val('pw2','google-pw-123');await ev("pwSave()");await wait(500);assert.ok(ev("D.me.has_pw"));
 ev("logout()");ev("AX_.tab='in';G_MODE='in';render()");await ev(`googleCb({credential:'${tok()}'})`);await wait(1200);assert.ok(ev("D.auth&&D.auth.user.name==='عمر'"),'google login');
 ev("logout()");ev("AX_.tab='in';G_MODE='in';render()");await ev(`googleCb({credential:'${tok({sub:'g-new',email:'new@example.com'})}'})`);await wait(600);assert.equal(ev("AX_.tab"),'reg','unknown google account is sent to registration');assert.ok(txt('#lerr').includes('لا يوجد حساب'));
 console.log('JS errors:',errs);assert.equal(errs.length,0);console.log('SMOKE5 OK');srv.close();process.exit(0)
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
