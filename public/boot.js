/* M3.3.1: رابط من الواجهة الجديدة إلى قسم بعينه في القديمة (/#imp مثلاً)، لما لم يُبنَ بعد. القسم لا يُفتح إلا لمن يراه دوره (go). */
{const h=location.hash.slice(1);if(D.auth&&h&&TABS[role()]&&TABS[role()].includes(h))view=h}
render();checkNet();if(D.auth)sync();
if('serviceWorker' in navigator&&/^https?:$/.test(location.protocol))navigator.serviceWorker.register('/sw.js').catch(()=>{});
