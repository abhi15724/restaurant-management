const C='pos-v4';self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(['/','/manifest.json','/style.css','/nav.js','/local.js'])));self.skipWaiting()});
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);if(r.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/'))return;
 e.respondWith((async()=>{const c=await caches.open(C),hit=await c.match(r),net=()=>fetch(r).then(res=>{if(res.ok)c.put(r,res.clone());return res});
  if(u.pathname.startsWith('/vendor/pglite/')&&hit)return hit;                            // big engine files: cache first
  if(r.mode==='navigate'||u.pathname.startsWith('/vendor/'))return net().catch(()=>hit||c.match('/')||Response.error()); // pages and shared code: network first
  if(hit){e.waitUntil(net().catch(()=>{}));return hit}return net().catch(()=>Response.error())})())});  // css/js: instant, refreshed in background
