// Loaded first on every page. Uses the server when it is configured; otherwise (or with ?mode=local) the app runs inside this browser and saves to its IndexedDB.
(() => {
  const orig = window.fetch.bind(window), qs = new URLSearchParams(location.search), sleep = ms => new Promise(r => setTimeout(r, ms));
  const isApi = u => { try { return new URL(u, location.origin).pathname.startsWith('/api/'); } catch { return false; } };
  if (qs.get('mode') === 'local') localStorage.mode = 'local'; if (qs.get('mode') === 'server') localStorage.removeItem('mode');
  const resetP = qs.get('reset') === '1' ? new Promise(res => { const r = indexedDB.deleteDatabase('/pglite/restaurant-local'); r.onsuccess = r.onerror = r.onblocked = () => res(); }) : Promise.resolve();
  const fail = (status, error) => async () => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });
  async function acquire() { if (!navigator.locks) return true; // one tab at a time may open the local database
    for (let i = 0; i < 20; i++) { if (await new Promise(res => navigator.locks.request('restaurant-local-db', { ifAvailable: true }, l => { if (!l) { res(false); return; } res(true); return new Promise(() => {}); }))) return true; await sleep(250); } return false; }
  async function boot() {
    await resetP;
    if (localStorage.mode !== 'local') { try { const r = await orig('/api/config'); if (r.ok && !(await r.json()).local_mode) return null; } catch {} } // server works -> use it
    if (!(await acquire())) return fail(423, 'The local data is open in another tab. Close the other tab and reload.');
    try { const [{ PGlite }, routes, core, migrations] = await Promise.all([import('/vendor/pglite/index.js'), import('/vendor/routes.mjs'), import('/vendor/local-core.mjs'), orig('/vendor/migrations.json').then(r => r.json())]);
      return await core.makeLocal({ PGlite, handle: routes.handle, seedDemo: routes.seedDemo, migrations, dbUrl: 'idb://restaurant-local' });
    } catch (e) { return fail(503, 'Could not start local storage: ' + e.message); } }
  let booting; window.fetch = (u, o) => { if (!isApi(u)) return orig(u, o); booting ||= boot(); return booting.then(L => L ? L(u, o) : orig(u, o)); };
})();
