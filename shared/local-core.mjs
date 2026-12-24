// In-browser mode: the same SQL and routes as the server, running on PGlite (Postgres in WebAssembly) saved in the browser's IndexedDB.
// Pure module: PGlite and the route handlers are injected so Node can test it. Single user (the seeded demo owner), no login.
const DEMO = '00000000-0000-0000-0000-0000000000d1';
export async function makeLocal({ PGlite, handle, seedDemo, migrations, dbUrl, options = {}, reason = '' }) {
  const db = new PGlite(dbUrl, options); await db.waitReady;
  await db.exec('create table if not exists schema_migrations(name text primary key)');
  for (const m of migrations) { if ((await db.query('select 1 from schema_migrations where name=$1', [m.name])).rows.length) continue;
    await db.exec(`begin; ${m.sql}\n; insert into schema_migrations values ('${m.name}'); commit;`); }
  await db.exec("do $$ begin if not exists (select 1 from pg_roles where rolname='app_user') then create role app_user nologin; end if; end $$; grant usage on schema public to app_user; grant all on all tables in schema public to app_user; grant all on all sequences in schema public to app_user; grant execute on all functions in schema public to app_user;");
  const exec = async (uid, fn) => { try { await db.query('begin'); await db.query("select set_config('app.user_id',$1,true)", [uid]); await db.query('set local role app_user');
    const r = await fn((s, p) => db.query(s, p).then(x => x.rows)); await db.query('commit'); return r; } catch (e) { await db.query('rollback').catch(() => {}); throw e; } };
  let chain = Promise.resolve(); const run = (uid, fn) => { const r = chain.then(() => exec(uid, fn)); chain = r.catch(() => {}); return r; };
  await run(DEMO, q => seedDemo(q, DEMO));
  const json = (status, data, type = 'application/json') => new Response(typeof data === 'string' ? data : JSON.stringify(data), { status, headers: { 'content-type': type } });
  return async function localFetch(url, opts = {}) {
    const u = new URL(url, 'http://local'), method = (opts.method || 'GET').toUpperCase(), p = u.pathname;
    if (p === '/api/config') return json(200, { auth_disabled: true, local_mode: true, local_reason: reason, auth_url: null, anon_key: null });
    if (p.startsWith('/api/public/')) return json(400, { error: 'Guest QR ordering needs the online version.' });
    if (p === '/api/tables' && method === 'GET') return json(200, []);
    if (p.startsWith('/api/tables')) return json(400, { error: 'QR tables need the online version, because guests phones must reach a server.' });
    try { const body = method === 'GET' ? {} : JSON.parse(opts.body || '{}');
      const out = await run(DEMO, q => handle({ method, pathname: p, P: u.searchParams, body, q, email: '', deps: { baseUrl: u.origin, makeQr() { throw new Error('online only'); }, qrSvg: async () => '' } }));
      return json(out[0], out[1], out[2]);
    } catch (e) { return json(400, { error: e.message }); } };
}
