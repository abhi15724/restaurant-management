(()=>{const L=[['/dashboard.html','Live'],['/','POS'],['/kot.html','Kitchen'],['/tables.html','Tables &amp; QR'],['/admin.html','Manager']];
addEventListener('DOMContentLoaded',()=>{const h=document.createElement('header'),p=location.pathname==='/index.html'?'/':location.pathname;h.className='top';
 h.innerHTML='<b>🍽 Restaurant</b>'+L.map(([u,t])=>`<a href="${u}"${p===u?' class=on':''}>${t}</a>`).join('')+'<span style="flex:1"></span><a href="#" id=lo>Sign out</a>';
 document.body.prepend(h);h.querySelector('#lo').onclick=e=>{e.preventDefault();localStorage.removeItem('token');location='/login.html'};
 fetch('/api/config').then(r=>r.json()).then(c=>{if(c.auth_disabled){const b=document.createElement('div');b.className='banner';b.textContent='TEST MODE: login is switched off. Anyone with this link has full access.';document.body.prepend(b)}}).catch(()=>{})})})();
