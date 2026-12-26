// Auth: Bearer JWT (HS256, secret in JWT_SECRET, user id in `sub`). DB: DATABASE_URL (Postgres) or in-memory PGlite with a demo tenant (dev/test only).
import http from 'http'; import fs from 'fs'; import path from 'path'; import { jwtVerify, createRemoteJWKSet } from 'jose'; import crypto from 'crypto'; import QRCode from 'qrcode'; import { handle, seedDemo } from './shared/routes.mjs';
const DEMO = '00000000-0000-0000-0000-0000000000d1', UUID = /^[0-9a-f-]{36}$/i, MIME = { html: 'text/html', js: 'text/javascript', json: 'application/json' };
const normBase = (v, req) => { let b = String(v || '').trim().replace(/\/+$/, ''); if (!b) return String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() + '://' + req.headers.host; return /^https?:\/\//i.test(b) ? b : 'https://' + b; }; // a QR without https:// is shown by phones as plain text
const GUEST = '00000000-0000-0000-0000-000000000000', hits = new Map();
const readJson = async req => { const b = req.body; // Vercel may pre-parse the body; plain Node streams it
  if (b !== undefined && b !== null && b !== '') return Buffer.isBuffer(b) ? JSON.parse(b.toString()) : typeof b === 'string' ? JSON.parse(b) : b;
  return JSON.parse(await new Promise(r => { let d = ''; req.on('data', c => d += c); req.on('end', () => r(d || '{}')); })); };
const exec = async (c, uid, fn) => { try { if (!/^[0-9a-f-]{36}$/i.test(uid)) throw new Error('bad user id'); // one round trip instead of three (the id is a validated uuid)
  const setup = `begin; select set_config('app.user_id','${uid}',true); set local role app_user`; if (c.exec) await c.exec(setup); else await c.query(setup);
  const r = await fn((s, p) => c.query(s, p).then(x => x.rows)); await c.query('commit'); return r; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } };
export async function makeHandler() {
  const noAuth = process.env.AUTH_DISABLED === '1'; if (noAuth) console.warn('AUTH_DISABLED=1: login is OFF, anyone can use this app. Testing only.');
  const jwks = process.env.JWKS_URL; if (!jwks && !process.env.JWT_SECRET && !noAuth) throw new Error('JWKS_URL or JWT_SECRET is required');
  const hs = process.env.JWT_SECRET ? new TextEncoder().encode(process.env.JWT_SECRET) : null, remote = jwks ? createRemoteJWKSet(new URL(jwks)) : null; // either or both: the key is chosen by the token's own algorithm
  const key = (h, t) => { if (h.alg === 'HS256') { if (hs) return hs; throw new Error('HS256 not enabled'); } if (remote) return remote(h, t); throw new Error('no public keys configured'); };
  const algs = [...(hs ? ['HS256'] : []), ...(remote ? ['RS256', 'ES256', 'EdDSA'] : [])]; let run;
  const qrSecret = process.env.QR_SECRET || process.env.JWT_SECRET || (noAuth ? 'test-mode-qr-secret' : undefined); if (!qrSecret) throw new Error('QR_SECRET is required when using JWKS_URL');
  const sign = p => crypto.createHmac('sha256', qrSecret).update(p).digest('base64url'), makeQr = (d, v) => { const p = Buffer.from(JSON.stringify({ d, v })).toString('base64url'); return p + '.' + sign(p); };
  const verifyQr = t => { try { const [p, s] = String(t || '').split('.'), e = sign(p); if (!s || s.length !== e.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(e))) return null; const x = JSON.parse(Buffer.from(p, 'base64url')); return UUID.test(x.d) && Number.isInteger(x.v) ? x : null; } catch { return null; } };
  if (process.env.DATABASE_URL) { if (noAuth || process.env.AUTO_MIGRATE === '1') await (await import('./migrate.mjs')).migrate(process.env.DATABASE_URL); const { default: pg } = await import('pg'), pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.PG_POOL_MAX || 1), idleTimeoutMillis: 5000, ssl: process.env.PG_SSL_NO_VERIFY ? { rejectUnauthorized: false } : undefined });
    run = async (uid, fn) => { const c = await pool.connect(); try { return await exec(c, uid, fn); } finally { c.release(); } }; }
  else { const { PGlite } = await import('@electric-sql/pglite'); const db = new PGlite(); for (const f of fs.readdirSync('db/migrations').sort()) await db.exec(fs.readFileSync('db/migrations/' + f, 'utf8'));
    await db.exec('create role app_user nologin; grant usage on schema public to app_user; grant all on all tables in schema public to app_user; grant all on all sequences in schema public to app_user; grant execute on all functions in schema public to app_user;');
    let chain = Promise.resolve(); run = (uid, fn) => { const r = chain.then(() => exec(db, uid, fn)); chain = r.catch(() => {}); return r; };
  }
  if (!process.env.DATABASE_URL || process.env.SEED_DEMO || noAuth) await run(DEMO, q => seedDemo(q, DEMO));
  return async (req, res) => {
    const u = new URL(req.url, 'http://x'), P = u.searchParams, send = (c, b, t = 'application/json') => { res.writeHead(c, { 'content-type': t }); res.end(typeof b === 'string' || Buffer.isBuffer(b) ? b : JSON.stringify(b)); };
    try {
      if (u.pathname.startsWith('/api/')) u.pathname = u.pathname.replace(/__/g, '/'); // the browser sends /api/a__b so hosting never has to route nested paths
      if (!u.pathname.startsWith('/api/')) { const p = path.join('public', path.normalize('/' + (u.pathname === '/' ? 'index.html' : u.pathname)));
        return fs.existsSync(p) && fs.statSync(p).isFile() ? send(200, fs.readFileSync(p), MIME[p.split('.').pop()] || 'text/plain') : send(404, 'not found', 'text/plain'); }
      if (u.pathname.startsWith('/api/public/')) { // guests: no login; signed table token only; per-IP rate limit (behind a proxy, make sure the real client IP reaches Node)
        const ip = req.socket.remoteAddress || '?', now = Date.now(), a = (hits.get(ip) || []).filter(x => now - x < 60000); a.push(now); hits.set(ip, a); if (a.length > 60) return send(429, { error: 'too many requests' });
        try { const b = req.method === 'POST' ? await readJson(req) : {}, tk = verifyQr(P.get('t') || b.t); if (!tk) return send(404, { error: 'invalid code' });
          const r = await run(GUEST, async q => { switch (u.pathname) {
            case '/api/public/menu': return (await q('select public_menu($1,$2) m', [tk.d, tk.v]))[0].m;
            case '/api/public/order': return (await q('select * from public_order($1,$2,$3::jsonb)', [tk.d, tk.v, JSON.stringify(b.items || [])]))[0];
            case '/api/public/status': return await q('select * from public_status($1,$2)', [tk.d, tk.v]);
            case '/api/public/pay': { const r = (await q('select * from public_pay_quote($1,$2)', [tk.d, tk.v]))[0], amount = Number(r.r_amount);
              const upi = `upi://pay?pa=${r.r_vpa}&pn=${encodeURIComponent(r.r_payee)}&am=${amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent('Table ' + r.r_label)}&tr=${r.r_ref}`;
              return { amount, payee: r.r_payee, ref: r.r_ref, upi, svg: await QRCode.toString(upi, { type: 'svg', margin: 1 }) }; }
            case '/api/public/paid': await q('select public_mark_paid($1,$2,$3)', [tk.d, tk.v, String(b.utr || '')]); return { ok: 1 };
            case '/api/public/payment': return (await q('select * from public_payment_status($1,$2)', [tk.d, tk.v]))[0] || { status: null };
            case '/api/public/bill': await q('select public_request_bill($1,$2)', [tk.d, tk.v]); return { ok: 1 }; } return null; });
          return r === null ? send(404, { error: 'not found' }) : send(200, r);
        } catch (e) { return send(400, { error: e.code === 'P0001' ? e.message : 'request failed' }); } }
      if (u.pathname === '/api/health') { // the app uses this to decide between the online server and browser-only storage
        try { await Promise.race([run(GUEST, q => q('select 1 as ok')), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))]); return send(200, { ok: true }); }
        catch { return send(503, { error: 'the online database is not reachable' }); } }
      if (u.pathname === '/api/config') return send(200, { auth_disabled: noAuth, auth_url: process.env.AUTH_URL || null, anon_key: process.env.AUTH_ANON_KEY || null });
      let uid, email; if (noAuth) uid = DEMO; else try { const pl = (await jwtVerify((/^Bearer (.+)$/.exec(req.headers.authorization || '') || [])[1] || '', key, { algorithms: algs, audience: process.env.JWT_AUDIENCE || undefined })).payload; uid = pl.sub; email = (pl.email_verified === true || pl.user_metadata?.email_verified === true) ? pl.email : ''; if (!UUID.test(uid)) throw 0; } catch { return send(401, { error: 'unauthenticated' }); }
      const body = req.method !== 'GET' ? await readJson(req) : {};
      const out = await run(uid, q => handle({ method: req.method, pathname: u.pathname, P, body, q, email, deps: { baseUrl: normBase(process.env.PUBLIC_URL, req), makeQr, qrSvg: url => QRCode.toString(url, { type: 'svg', margin: 1 }) } }));
      send(out[0], out[1], out[2]);
    } catch (e) { send(400, { error: e.message }); } };
}
export async function start(port = 3000) { const srv = http.createServer(await makeHandler()); await new Promise(r => srv.listen(port, r)); return srv; }
