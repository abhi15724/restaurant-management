// Loaded first on every page. Uses the server when it is configured; otherwise (or with ?mode=local) the app runs inside this browser and saves to its IndexedDB.
(() => {
  const orig = window.fetch.bind(window), qs = new URLSearchParams(location.search), sleep = ms => new Promise(r => setTimeout(r, ms));
  const isApi = u => { try { return new URL(u, location.origin).pathname.startsWith('/api/'); } catch { return false; } }, isCfg = u => { try { return new URL(u, location.origin).pathname === '/api/config'; } catch { return false; } };
  if (qs.get('mode') === 'local') localStorage.mode = 'local'; if (qs.get('mode') === 'server') { localStorage.removeItem('mode'); sessionStorage.removeItem('cfg'); }
  try { navigator.serviceWorker?.register('/sw.js'); } catch {}
  document.head.insertAdjacentHTML('beforeend', `<link rel=icon href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🍽</text></svg>"><meta name=theme-color content="#c2410c">`);
  const cfg = () => { try { const x = JSON.parse(sessionStorage.cfg || 'null'); return x && Date.now() - x.t < 300000 ? x.v : null; } catch { return null; } }; // server settings cached 5 min: one fewer request per page
  const resetP = qs.get('reset') === '1' ? new Promise(res => { const r = indexedDB.deleteDatabase('/pglite/restaurant-local'); r.onsuccess = r.onerror = r.onblocked = () => res(); }) : Promise.resolve();
  const fail = (status, error) => async () => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });
  const splash = () => { const d = document.createElement('div'); d.id = 'boot'; d.innerHTML = '<div><div class=spin></div><b>Starting local storage…</b><br><small>The first time takes a few seconds</small></div>'; const add = () => document.body.append(d); document.body ? add() : addEventListener('DOMContentLoaded', add); return () => d.remove(); };
  async function acquire() { if (!navigator.locks) return true; // one tab at a time may open the local database
    for (let i = 0; i < 20; i++) { if (await new Promise(res => navigator.locks.request('restaurant-local-db', { ifAvailable: true }, l => { if (!l) { res(false); return; } res(true); return new Promise(() => {}); }))) return true; await sleep(250); } return false; }
  async function boot() {
    await resetP;
    if (localStorage.mode !== 'local') { const c = cfg(); if (c) { if (!c.local_mode) return null; } else { try { const r = await orig('/api/config'); if (r.ok) { const j = await r.json(); sessionStorage.cfg = JSON.stringify({ t: Date.now(), v: j }); if (!j.local_mode) return null; } } catch {} } } // server works -> use it
    const done = splash();
    try { if (!(await acquire())) return fail(423, 'The local data is open in another tab. Close the other tab and reload.');
      const [{ PGlite }, routes, core, migrations] = await Promise.all([import('/vendor/pglite/index.js'), import('/vendor/routes.mjs'), import('/vendor/local-core.mjs'), orig('/vendor/migrations.json').then(r => r.json())]);
      return await core.makeLocal({ PGlite, handle: routes.handle, seedDemo: routes.seedDemo, migrations, dbUrl: 'idb://restaurant-local', options: { relaxedDurability: true } });
    } catch (e) { return fail(503, 'Could not start local storage: ' + e.message); } finally { done(); } }
  let booting; window.fetch = (u, o) => { if (!isApi(u)) return orig(u, o); booting ||= boot();
    return booting.then(L => L ? L(u, o) : (isCfg(u) && cfg() ? new Response(JSON.stringify(cfg()), { headers: { 'content-type': 'application/json' } }) : orig(u, o))); };
})();
