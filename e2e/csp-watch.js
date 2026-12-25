// M3.8.1 (طلب المنسّق على #275): مراقب CSP لصفحات لوحة المنصة في jsdom، الذي لا يطبّق CSP. يسجّل في v كل ما تمنعه CSP على
// /app/admin لو كان المتصفح يطبّقها، ويثبت e2e/app-admin.js أنه يلتقط كل نوع. تستعمله e2e/app-admin*.js.
// مراقب CSP: يسجّل في v كل ما تمنعه CSP أعلاه لو كان المتصفح يطبّقها. origin أصل الصفحة.
// M4.1.3: وo.google لصفحات التطبيق (APP_CSP في lib/api/router.ts): سكربت Google Identity Services وورقة أنماطه وإطاره وطلباته من
// https://accounts.google.com مسموحة، وما سواها كما في اللوحة. وتستعمله e2e/app-login.js وapp-sale.js وapp-home.js.
function cspWatch(w,origin,v,o={}){
 const G=o.google?['https://accounts.google.com']:[];
 const okSrc=(u,extra=[])=>{try{const x=new URL(u,origin);return x.origin===origin||extra.some(e=>e.endsWith(':')?x.protocol===e:x.origin===e)}catch{return false}};
 let bundleCss=null;
 const seen=new WeakMap(),put=(el,r)=>{const k=seen.get(el)||new Set();if(!k.has(r)){k.add(r);seen.set(el,k);v.push(r)}};
 const check=el=>{
  if(el.nodeType!==1)return;
  const t=el.tagName.toLowerCase(),push=r=>put(el,r);
  for(const a of el.getAttributeNames())if(/^on/i.test(a))push('handler '+t+' '+a);
  for(const a of ['href','src','action','formaction'])if(/^\s*javascript:/i.test(el.getAttribute(a)||''))push('javascript: '+t);
  if(t==='script'){const s=el.getAttribute('src');if(!s)push('inline script');else if(!okSrc(s,G))push('script from '+s)}
  // نسخة الاختبار (iife) تضع CSS البناء في عنصر style واحد في head أول ما تعمل، والبناء الحقيقي يربطه ملفاً (/app/assets/*.css، يفحصه
  // آخر هذا الملف). فهذا العنصر وحده مستثنى: الأول، في head، ونصه CSS ‏Tailwind.
  if(t==='style'){if(!bundleCss&&el.parentNode===w.document.head&&/^\/\*! tailwindcss v/.test(el.textContent||'')){bundleCss=el;return}if(el!==bundleCss)push('style element')}
  if(t==='link'&&/stylesheet/i.test(el.getAttribute('rel')||'')&&!okSrc(el.getAttribute('href'),['https://fonts.googleapis.com',...G]))push('stylesheet from '+el.getAttribute('href'));
  if(t==='img'&&el.getAttribute('src')&&!okSrc(el.getAttribute('src'),['blob:','data:']))push('image from '+el.getAttribute('src'));
  if(t==='iframe'&&G.length&&el.getAttribute('src')&&okSrc(el.getAttribute('src'),G)&&new URL(el.getAttribute('src'),origin).origin!==origin){/* إطار Google وحده */}
  else if(['iframe','object','embed','base'].includes(t))push(t);
  for(const c of el.children)check(c)};
 new w.MutationObserver(ms=>{for(const m of ms){if(m.type==='attributes')check(m.target);for(const n of m.addedNodes)check(n)}}).observe(w.document,{subtree:true,childList:true,attributes:true});
 const ev=w.eval;w.eval=function(...a){v.push('eval');return ev.apply(this,a)};
 const F=w.Function;w.Function=function(...a){v.push('new Function');return F(...a)};
 const st=w.setTimeout;w.setTimeout=function(f,...a){if(typeof f==='string')v.push('setTimeout string');return st.call(this,f,...a)};
 const fe=w.fetch;w.fetch=function(u,o){if(!okSrc(String(u),G))v.push('fetch to '+u);return fe.call(this,u,o)};
 return {scan:()=>check(w.document.documentElement)}}

module.exports={cspWatch};
