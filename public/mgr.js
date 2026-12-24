// Shared by the Manager pages. Each page defines reload() and then calls boot().
const T=localStorage.token||(location='/login.html'),$=i=>document.getElementById(i),v=i=>$(i).value,E=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');let O;
const api=async(p,b,m)=>{const r=await fetch('/api/'+p,{method:m||(b?'POST':'GET'),headers:{'content-type':'application/json',authorization:'Bearer '+T},body:b&&JSON.stringify({...b,outlet:O})});
 if(r.status==401)localStorage.removeItem('token');if(!r.ok)throw new Error((await r.json()).error||r.status);return r.headers.get('content-type').includes('csv')?r.text():r.json()};
const add=async(p,b,m)=>{try{await api(p,b,m);$('msg').textContent='Saved';await reload()}catch(e){$('msg').textContent=e.message}};
const boot=async()=>{try{O=(await api('menu')).outlet.id;await reload()}catch(e){$('msg').textContent=e.message}};
const rows=(h,a,cols,empty)=>'<tr>'+h.map(x=>'<th>'+x).join('')+'</tr>'+(a.length?a.map(x=>'<tr>'+cols(x)+'</tr>').join(''):`<tr><td colspan=${h.length} class=empty>${empty}</td></tr>`);
