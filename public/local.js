// Loaded first on every page. The online server (Supabase) is always tried first. Only if it is unreachable does the app
// fall back to saving inside this browser (IndexedDB), and it says so, with the reason, in a banner.
(() => {
  const orig = window.fetch.bind(window), qs = new URLSearchParams(location.search), sleep = ms => new Promise(r => setTimeout(r, ms));
  const path = u => { try { return new URL(u, location.origin).pathname; } catch { return ''; } }, isApi = u => path(u).startsWith('/api/'), isCfg = u => path(u) === '/api/config';
  localStorage.removeItem('mode'); // older versions pinned local mode forever; that must never stick again
  if (qs.get('mode') === 'local') sessionStorage.mode = 'local'; // forced local: this browser tab session only
  if (qs.get('mode') === 'server' || qs.get('retry') === '1') { sessionStorage.removeItem('mode'); sessionStorage.removeItem('cfg'); sessionStorage.removeItem('why'); }
  try { navigator.serviceWorker?.register('/sw.js'); } catch {}
  document.head.insertAdjacentHTML('beforeend', `<link rel=icon href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🍽</text></svg>"><meta name=theme-color content="#c2410c">`);
  const cfg = () => { try { const x = JSON.parse(sessionStorage.cfg || 'null'); return x && Date.now() - x.t < 300000 ? x.v : null; } catch { return null; } }; // healthy-server result cached 5 min
  const resetP = qs.get('reset') === '1' ? new Promise(res => { const r = indexedDB.deleteDatabase('/pglite/restaurant-local'); r.onsuccess = r.onerror = r.onblocked = () => res(); }) : Promise.resolve();
  const fail = (status, error) => async () => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });
  const splash = () => { const d = document.createElement('div'); d.id = 'boot'; d.innerHTML = '<div><div class=spin></div><b>Starting local storage…</b><br><small>The first time takes a few seconds</small></div>'; const add = () => document.body.append(d); document.body ? add() : addEventListener('DOMContentLoaded', add); return () => d.remove(); };
  async function acquire() { if (!navigator.locks) return true; // one tab at a time may open the local database
    for (let i = 0; i < 20; i++) { if (await new Promise(res => navigator.locks.request('restaurant-local-db', { ifAvailable: true }, l => { if (!l) { res(false); return; } res(true); return new Promise(() => {}); }))) return true; await sleep(250); } return false; }
  async function probe() { // is the online server up AND can it reach its database?
    try { const h = await orig('/api/health'); if (!h.ok) { let why = 'the online server answered with an error'; try { why = ((await h.json()).error || why).slice(0, 160); } catch {} return { ok: false, why }; }
      return { ok: true, config: await (await orig('/api/config')).json() }; } catch { return { ok: false, why: 'the online server could not be reached' }; } }
  async function boot() {
    await resetP; let why = '';
    if (location.pathname === '/order.html') return null; // guests always use the online server, never a browser-only copy
    if (sessionStorage.mode === 'local') why = 'you chose local mode';
    else { let c = cfg(); if (!c) { const r = await probe(); if (r.ok) { c = r.config; sessionStorage.cfg = JSON.stringify({ t: Date.now(), v: c }); } else why = r.why; } if (c) return null; } // online works -> use it
    sessionStorage.why = why; const done = splash();
    try { if (!(await acquire())) return fail(423, 'The local data is open in another tab. Close the other tab and reload.');
      const [{ PGlite }, routes, core, migrations] = await Promise.all([import('/vendor/pglite/index.js'), import('/vendor/routes.mjs'), import('/vendor/local-core.mjs'), orig('/vendor/migrations.json').then(r => r.json())]);
      return await core.makeLocal({ PGlite, handle: routes.handle, seedDemo: routes.seedDemo, migrations, dbUrl: 'idb://restaurant-local', options: { relaxedDurability: true }, reason: why });
    } catch (e) { return fail(503, 'Could not start local storage: ' + e.message); } finally { done(); } }
  const flat = u => typeof u === 'string' ? u.replace(/^\/api\/([^/?#]+)\/([^?#]+)/, (m, a, b) => '/api/' + a + '__' + b.replace(/\//g, '__')) : u; // /api/tables/rotate -> /api/tables__rotate (one path segment works on every host)
  let booting; window.fetch = (u, o) => { if (!isApi(u)) return orig(u, o); booting ||= boot();
    return booting.then(L => L ? L(u, o) : (isCfg(u) && cfg() ? new Response(JSON.stringify(cfg()), { headers: { 'content-type': 'application/json' } }) : orig(flat(u), o))); };
})();
