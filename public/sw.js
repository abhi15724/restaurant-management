const C='pos-v5';self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(['/','/manifest.json','/style.css','/nav.js','/local.js'])));self.skipWaiting()});
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);if(r.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/'))return;
 e.respondWith((async()=>{const c=await caches.open(C),hit=await c.match(r);
  if(u.pathname.startsWith('/vendor/pglite/')&&hit)return hit;                                  // the big local engine: cache first
  try{const res=await fetch(r);if(res.ok)c.put(r,res.clone());return res}catch{return hit||c.match('/')||Response.error()}})())}); // everything else: network first, cache only when offline
