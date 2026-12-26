// Shared by the Manager pages. Each page defines reload() and then calls boot().
const T=localStorage.token||(location='/login.html'),$=i=>document.getElementById(i),v=i=>$(i).value,E=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');const jx=async r=>{const t=await r.text();try{return JSON.parse(t)}catch{return{error:r.status>=500?'The server did not answer in time. Wait a few seconds and try again.':'Unexpected reply from the server (HTTP '+r.status+': '+t.replace(/\s+/g,' ').slice(0,90)+')'}}};
let O;
const ready=(async()=>{const r=await fetch('/api/menu',{headers:{authorization:'Bearer '+T}});if(r.status==401){localStorage.removeItem('token');location='/login.html';return}const j=await jx(r);if(!r.ok)throw new Error(j.error);if(!j.outlet)throw new Error('No restaurant found for this account. Finish setup on the sign-in page.');O=j.outlet.id})();
const api=async(p,b,m)=>{await ready;const r=await fetch('/api/'+p,{method:m||(b?'POST':'GET'),headers:{'content-type':'application/json',authorization:'Bearer '+T},body:b&&JSON.stringify({...b,outlet:O})});
 if(r.status==401)localStorage.removeItem('token');if(!r.ok)throw new Error((await jx(r)).error||r.status);return r.headers.get('content-type').includes('csv')?r.text():r.json()};
const add=async(p,b,m)=>{try{await api(p,b,m);$('msg').textContent='Saved';await reload()}catch(e){$('msg').textContent=e.message}};
const boot=async()=>{try{await ready;await reload()}catch(e){$('msg').textContent=e.message}};
const rows=(h,a,cols,empty)=>'<tr>'+h.map(x=>'<th>'+x).join('')+'</tr>'+(a.length?a.map(x=>'<tr>'+cols(x)+'</tr>').join(''):`<tr><td colspan=${h.length} class=empty>${empty}</td></tr>`);
