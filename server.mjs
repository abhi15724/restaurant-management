// Auth: Bearer JWT (HS256, secret in JWT_SECRET, user id in `sub`). DB: DATABASE_URL (Postgres) or in-memory PGlite with a demo tenant (dev/test only).
import http from 'http'; import fs from 'fs'; import path from 'path'; import { jwtVerify, createRemoteJWKSet } from 'jose'; import crypto from 'crypto'; import QRCode from 'qrcode';
const DEMO = '00000000-0000-0000-0000-0000000000d1', UUID = /^[0-9a-f-]{36}$/i, MIME = { html: 'text/html', js: 'text/javascript', json: 'application/json' };
const MGR = new Set(['POST /api/ingredients', 'POST /api/purchases', 'POST /api/wastage', 'POST /api/menu-items', 'GET /api/menu-items', 'PUT /api/menu-items', 'DELETE /api/menu-items', 'GET /api/team', 'POST /api/invites', 'POST /api/tickets/void', 'PUT /api/settings', 'GET /api/settings', 'GET /api/invoice-gaps', 'GET /api/tables', 'POST /api/tables', 'POST /api/tables/rotate', 'DELETE /api/tables', 'GET /api/staff', 'POST /api/staff', 'POST /api/attendance', 'POST /api/payroll', 'POST /api/expenses', 'GET /api/pnl', 'GET /api/gst.csv']);
const GUEST = '00000000-0000-0000-0000-000000000000', hits = new Map();
const readJson = async req => { const b = req.body; // Vercel may pre-parse the body; plain Node streams it
  if (b !== undefined && b !== null && b !== '') return Buffer.isBuffer(b) ? JSON.parse(b.toString()) : typeof b === 'string' ? JSON.parse(b) : b;
  return JSON.parse(await new Promise(r => { let d = ''; req.on('data', c => d += c); req.on('end', () => r(d || '{}')); })); };
const BILL = ['owner', 'manager', 'cashier'], KITCHEN = ['owner', 'manager', 'chef'];
const ROLES = { 'POST /api/payments/confirm': BILL, 'GET /api/live': BILL, 'POST /api/tickets/confirm': BILL, 'POST /api/tabs/items': BILL, 'POST /api/tabs/settle': BILL, 'POST /api/tickets/status': KITCHEN, 'POST /api/bills': ['owner', 'manager', 'cashier'], 'POST /api/devices': ['owner', 'manager', 'cashier'], 'POST /api/kot/status': ['owner', 'manager', 'chef'] };
const RECIPE_SQL = 'insert into recipe_items select m.org_id,m.id,i.id,$3 from menu_items m join ingredients i on i.id=$2 where m.id=$1';
const exec = async (c, uid, fn) => { try { await c.query('begin'); await c.query("select set_config('app.user_id',$1,true)", [uid]); await c.query('set local role app_user');
  const r = await fn((s, p) => c.query(s, p).then(x => x.rows)); await c.query('commit'); return r; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } };
export async function makeHandler() {
  const noAuth = process.env.AUTH_DISABLED === '1'; if (noAuth) console.warn('AUTH_DISABLED=1: login is OFF, anyone can use this app. Testing only.');
  const jwks = process.env.JWKS_URL; if (!jwks && !process.env.JWT_SECRET && !noAuth) throw new Error('JWKS_URL or JWT_SECRET is required');
  const key = jwks ? createRemoteJWKSet(new URL(jwks)) : new TextEncoder().encode(process.env.JWT_SECRET), algs = jwks ? ['RS256', 'ES256', 'EdDSA'] : ['HS256']; let run;
  const qrSecret = process.env.QR_SECRET || process.env.JWT_SECRET || (noAuth ? 'test-mode-qr-secret' : undefined); if (!qrSecret) throw new Error('QR_SECRET is required when using JWKS_URL');
  const sign = p => crypto.createHmac('sha256', qrSecret).update(p).digest('base64url'), makeQr = (d, v) => { const p = Buffer.from(JSON.stringify({ d, v })).toString('base64url'); return p + '.' + sign(p); };
  const verifyQr = t => { try { const [p, s] = String(t || '').split('.'), e = sign(p); if (!s || s.length !== e.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(e))) return null; const x = JSON.parse(Buffer.from(p, 'base64url')); return UUID.test(x.d) && Number.isInteger(x.v) ? x : null; } catch { return null; } };
  if (process.env.DATABASE_URL) { if (noAuth) await (await import('./migrate.mjs')).migrate(process.env.DATABASE_URL); const { default: pg } = await import('pg'), pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.PG_POOL_MAX || 1), idleTimeoutMillis: 5000, ssl: process.env.PG_SSL_NO_VERIFY ? { rejectUnauthorized: false } : undefined });
    run = async (uid, fn) => { const c = await pool.connect(); try { return await exec(c, uid, fn); } finally { c.release(); } }; }
  else { const { PGlite } = await import('@electric-sql/pglite'); const db = new PGlite(); for (const f of fs.readdirSync('db/migrations').sort()) await db.exec(fs.readFileSync('db/migrations/' + f, 'utf8'));
    await db.exec('create role app_user nologin; grant usage on schema public to app_user; grant all on all tables in schema public to app_user; grant all on all sequences in schema public to app_user; grant execute on all functions in schema public to app_user;');
    let chain = Promise.resolve(); run = (uid, fn) => { const r = chain.then(() => exec(db, uid, fn)); chain = r.catch(() => {}); return r; };
  }
  if (!process.env.DATABASE_URL || process.env.SEED_DEMO || noAuth) await run(DEMO, async q => { if ((await q('select 1 from members where user_id=$1', [DEMO])).length) return; const org = (await q("select create_org('Demo Cafe','Main','D') id"))[0].id;
      const ing = (await q("insert into ingredients(org_id,name,unit) values ($1,'paneer','kg') returning id", [org]))[0].id;
      const tikka = (await q("insert into menu_items(org_id,name,price) values ($1,'Paneer Tikka',200) returning id", [org]))[0].id;
      await q("insert into menu_items(org_id,name,price) values ($1,'Naan',40)", [org]); await q('insert into recipe_items values ($1,$2,$3,0.5)', [org, tikka, ing]);
      await q('select record_purchase((select id from outlets),$1,10,1000)', [ing]); });
  return async (req, res) => {
    const u = new URL(req.url, 'http://x'), P = u.searchParams, send = (c, b, t = 'application/json') => { res.writeHead(c, { 'content-type': t }); res.end(typeof b === 'string' || Buffer.isBuffer(b) ? b : JSON.stringify(b)); };
    try {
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
      if (u.pathname === '/api/config') return send(200, { auth_disabled: noAuth, auth_url: process.env.AUTH_URL || null, anon_key: process.env.AUTH_ANON_KEY || null });
      let uid, email; if (noAuth) uid = DEMO; else try { const pl = (await jwtVerify((/^Bearer (.+)$/.exec(req.headers.authorization || '') || [])[1] || '', key, { algorithms: algs, audience: process.env.JWT_AUDIENCE || undefined })).payload; uid = pl.sub; email = (pl.email_verified === true || pl.user_metadata?.email_verified === true) ? pl.email : ''; if (!UUID.test(uid)) throw 0; } catch { return send(401, { error: 'unauthenticated' }); }
      const body = req.method !== 'GET' ? await readJson(req) : {};
      const out = await run(uid, async q => {
        const rt = req.method + ' ' + u.pathname, o = body.outlet || P.get('outlet');
        const need = MGR.has(rt) ? ['owner', 'manager'] : ROLES[rt]; if (need) { const r = (await q('select my_role(org_id) r from outlets where id=$1', [o]))[0]?.r; if (!need.includes(r)) return [403, { error: 'forbidden' }]; }
        switch (rt) {
          case 'POST /api/org': { const id = (await q('select create_org($1,$2,$3) id', [body.name, body.outlet_name, body.prefix]))[0].id; return [200, { org: id, outlet: (await q('select id from outlets where org_id=$1', [id]))[0].id }]; }
          case 'GET /api/menu': return [200, { outlet: (await q('select id,name from outlets limit 1'))[0], items: await q('select id,name,price::float from menu_items where active order by name') }];
          case 'POST /api/bills': { const id = (await q('select create_bill_idem($1,$2,$3::jsonb,$4,$5,$6,$7) id', [body.outlet, body.client_id, JSON.stringify(body.items), body.discount || 0, body.mode, body.device ?? null, body.n ?? null]))[0].id;
            return [200, { id, ...(await q('select invoice_no,total::float from orders where id=$1', [id]))[0] }]; }
          case 'GET /api/ingredients': return [200, await q('select i.id,i.name,i.unit,i.avg_cost::float,coalesce(sum(s.qty),0)::float stock from ingredients i left join stock_movements s on s.ingredient_id=i.id and s.outlet_id=$1 group by i.id order by i.name', [o])];
          case 'POST /api/ingredients': return [200, (await q('insert into ingredients(org_id,name,unit) select org_id,$2,$3 from outlets where id=$1 returning id', [o, body.name, body.unit]))[0]];
          case 'POST /api/purchases': await q('select record_purchase($1,$2,$3,$4)', [o, body.ingredient_id, body.qty, body.cost]); return [200, { ok: 1 }];
          case 'POST /api/wastage': await q('select record_wastage($1,$2,$3)', [o, body.ingredient_id, body.qty]); return [200, { ok: 1 }];
          case 'POST /api/menu-items': { const id = (await q('insert into menu_items(org_id,name,price) select org_id,$2,$3 from outlets where id=$1 returning id', [o, body.name, body.price]))[0].id;
            for (const r of body.recipe || []) await q(RECIPE_SQL, [id, r.ingredient_id, r.qty]); return [200, { id }]; }
          case 'GET /api/menu-items': return [200, await q(`select m.id,m.name,m.price::float,
            coalesce((select sum(r.qty*i.avg_cost) from recipe_items r join ingredients i on i.id=r.ingredient_id where r.menu_item_id=m.id),0)::float food_cost,
            coalesce((select json_agg(json_build_object('ingredient_id',r.ingredient_id,'qty',r.qty::float,'name',i.name)) from recipe_items r join ingredients i on i.id=r.ingredient_id where r.menu_item_id=m.id),'[]') recipe
            from menu_items m where m.active order by m.name`)];
          case 'PUT /api/menu-items': { await q('update menu_items set name=$2,price=$3 where id=$1', [body.id, body.name, body.price]); await q('delete from recipe_items where menu_item_id=$1', [body.id]);
            for (const r of body.recipe || []) await q(RECIPE_SQL, [body.id, r.ingredient_id, r.qty]); return [200, { ok: 1 }]; }
          case 'DELETE /api/menu-items': await q('update menu_items set active=false where id=$1', [body.id]); return [200, { ok: 1 }];
          case 'GET /api/me': return [200, (await q('select id outlet,my_role(org_id) role from outlets limit 1'))[0] || {}];
          case 'POST /api/devices': return [200, { code: (await q('select register_device($1) c', [o]))[0].c }];
          case 'POST /api/invites/accept': return [200, { joined: (await q('select accept_invites($1) n', [email || '']))[0].n }];
          case 'POST /api/invites': { const r = await q(`insert into invites select org_id,lower($2),$3 from outlets where id=$1 and (my_role(org_id)='owner' or ($3 in ('cashier','chef') and my_role(org_id)='manager'))
            on conflict (org_id,email) do update set role=excluded.role, code=excluded.code returning email,code`, [o, body.email, body.role]); return r.length ? [200, { ok: 1, code: r[0].code }] : [403, { error: 'forbidden' }]; }
          case 'GET /api/team': return [200, await q(`select 'member' kind,user_id::text who,role from members where org_id=(select org_id from outlets where id=$1)
            union all select 'invite',email,role from invites where org_id=(select org_id from outlets where id=$1)`, [o])];
          case 'GET /api/kot': return [200, await q(`select o.id,o.invoice_no,o.kot_status,o.created_at,(select json_agg(json_build_object('name',m.name,'qty',oi.qty::float)) from order_items oi join menu_items m on m.id=oi.menu_item_id where oi.order_id=o.id) items
            from orders o where o.outlet_id=$1 and o.kot_status<>'served' and o.created_at>now()-interval '1 day' order by o.created_at`, [o])];
          case 'POST /api/kot/status': await q('update orders set kot_status=$2 where id=$1 and outlet_id=$3', [body.order_id, body.status, o]); return [200, { ok: 1 }];
          case 'POST /api/invites/redeem': return [200, { role: (await q('select accept_invite_code($1) r', [body.code || '']))[0].r }];
          case 'POST /api/tabs/items': { const id = (await q('select fire_ticket($1,$2,$3::jsonb) id', [o, body.label, JSON.stringify(body.items || [])]))[0].id; return [200, { id, ...(await q('select kot_no from tickets where id=$1', [id]))[0] }]; }
          case 'GET /api/tab': return [200, await q(`select m.name,sum(ti.qty)::float qty,m.price::float from tickets k join ticket_items ti on ti.ticket_id=k.id join menu_items m on m.id=ti.menu_item_id join tabs t on t.id=k.tab_id
            where t.outlet_id=$1 and t.label=$2 and t.status='open' and k.status<>'void' and k.confirmed group by m.id order by m.name`, [o, P.get('label')])];
          case 'POST /api/tabs/settle': { const id = (await q('select settle_tab($1,$2,$3,$4,$5,$6,$7) id', [o, body.label, body.client_id, body.discount || 0, body.mode, body.device ?? null, body.n ?? null]))[0].id;
            return [200, { id, ...(await q('select invoice_no,total::float from orders where id=$1', [id]))[0] }]; }
          case 'GET /api/tickets': return [200, await q(`select k.id,k.kot_no,k.status,k.created_at,t.label,(select json_agg(json_build_object('name',m.name,'qty',ti.qty::float)) from ticket_items ti join menu_items m on m.id=ti.menu_item_id where ti.ticket_id=k.id) items
            from tickets k join tabs t on t.id=k.tab_id where k.outlet_id=$1 and k.status in ('new','preparing','ready') and k.confirmed and t.status='open' order by k.created_at`, [o])];
          case 'POST /api/tickets/status': if (!['new', 'preparing', 'ready', 'served'].includes(body.status)) return [400, { error: 'bad status' }];
            await q("update tickets set status=$2 where id=$1 and outlet_id=$3 and status<>'void'", [body.ticket_id, body.status, o]); return [200, { ok: 1 }];
          case 'POST /api/tickets/void': await q('select void_ticket($1,$2)', [body.ticket_id, body.reason]); return [200, { ok: 1 }];
          case 'GET /api/settings': return [200, (await q('select g.legal_name,g.address,g.gstin,g.fssai,o.gst_rate::float,o.upi_vpa from outlets o join orgs g on g.id=o.org_id where o.id=$1', [o]))[0]];
          case 'PUT /api/settings': await q('update orgs set legal_name=$2,address=$3,gstin=$4,fssai=$5 where id=(select org_id from outlets where id=$1)', [o, body.legal_name || null, body.address || null, body.gstin || null, body.fssai || null]);
            await q('update outlets set gst_rate=$2, upi_vpa=$3 where id=$1', [o, body.gst_rate, body.upi_vpa || null]); return [200, { ok: 1 }];
          case 'GET /api/invoice-gaps': return [200, await q('select device,missing from invoice_gaps($1)', [o])];
          case 'GET /api/invoice': return [200, (await q(`select o.invoice_no,o.created_at,o.subtotal::float,o.discount::float,o.cgst::float,o.sgst::float,o.total::float,g.name org_name,g.legal_name,g.gstin,g.fssai,g.address,u.gst_rate::float,
            (select json_agg(json_build_object('name',m.name,'qty',oi.qty::float,'price',oi.price::float)) from order_items oi join menu_items m on m.id=oi.menu_item_id where oi.order_id=o.id) items
            from orders o join outlets u on u.id=o.outlet_id join orgs g on g.id=o.org_id where o.id=$1 and o.outlet_id=$2`, [P.get('id'), o]))[0] || {}];
          case 'GET /api/tables': { const base = process.env.PUBLIC_URL || 'http://' + req.headers.host, rows = await q('select id,label,qr_version from dining_tables where outlet_id=$1 and active order by label', [o]);
            return [200, await Promise.all(rows.map(async r => { const url = `${base}/order.html?t=${makeQr(r.id, r.qr_version)}`; return { id: r.id, label: r.label, url, svg: await QRCode.toString(url, { type: 'svg', margin: 1 }) }; }))]; }
          case 'POST /api/tables': return [200, (await q('insert into dining_tables(org_id,outlet_id,label) select org_id,id,$2 from outlets where id=$1 on conflict (outlet_id,label) do update set active=true, qr_version=dining_tables.qr_version+1 returning id', [o, String(body.label || '').trim()]))[0]];
          case 'POST /api/tables/rotate': await q('update dining_tables set qr_version=qr_version+1 where id=$1 and outlet_id=$2', [body.id, o]); return [200, { ok: 1 }];
          case 'DELETE /api/tables': await q('update dining_tables set active=false where id=$1 and outlet_id=$2', [body.id, o]); return [200, { ok: 1 }];
          case 'POST /api/payments/confirm': { const oid = (await q('select confirm_payment($1,$2) id', [body.payment_id, body.ok !== false]))[0].id;
            return [200, oid ? { id: oid, ...(await q('select invoice_no,total::float from orders where id=$1', [oid]))[0] } : { ok: 1 }]; }
          case 'POST /api/tickets/confirm': await q('select confirm_ticket($1,$2)', [body.ticket_id, body.ok !== false]); return [200, { ok: 1 }];
          case 'GET /api/live': return [200, await q(`select t.label,t.bill_requested_at,(select json_build_object('id',p.id,'amount',p.amount::float,'utr',p.utr,'ref',p.ref) from tab_payments p where p.tab_id=t.id and p.status='claimed' order by p.created_at desc limit 1) payment,(select json_agg(json_build_object('id',k.id,'kot_no',k.kot_no,'status',k.status,'confirmed',k.confirmed,'source',k.source,
              'items',(select json_agg(json_build_object('name',m.name,'qty',ti.qty::float)) from ticket_items ti join menu_items m on m.id=ti.menu_item_id where ti.ticket_id=k.id)) order by k.kot_no) from tickets k where k.tab_id=t.id and k.status<>'void') tickets
            from tabs t where t.outlet_id=$1 and t.status='open' order by t.created_at`, [o])];
          case 'GET /api/staff': return [200, await q('select id,name,monthly_salary::float,pf_pct::float from staff where outlet_id=$1 order by name', [o])];
          case 'POST /api/staff': return [200, (await q('insert into staff(org_id,outlet_id,name,monthly_salary,pf_pct) select org_id,id,$2,$3,$4 from outlets where id=$1 returning id', [o, body.name, body.monthly_salary, body.pf_pct || 0]))[0]];
          case 'POST /api/attendance': await q('insert into attendance(org_id,staff_id,day,present) select org_id,id,$2,$3 from staff where id=$1 and outlet_id=$4 on conflict (staff_id,day) do update set present=excluded.present', [body.staff_id, body.day, body.present !== false, o]); return [200, { ok: 1 }];
          case 'POST /api/payroll': return [200, { gross: +(await q('select run_payroll($1,$2) v', [o, body.month]))[0].v }];
          case 'POST /api/expenses': await q('insert into expenses(org_id,outlet_id,category,amount) select org_id,id,$2,$3 from outlets where id=$1', [o, body.category, body.amount]); return [200, { ok: 1 }];
          case 'GET /api/gst.csv': { const r = await q('select day::text,invoices::int,taxable,cgst,sgst,total from gst_summary($1,$2,$3)', [o, P.get('from'), P.get('to')]);
            return [200, 'date,invoices,taxable,cgst,sgst,total\n' + r.map(x => Object.values(x).join(',')).join('\n'), 'text/csv']; }
          case 'GET /api/pnl': return [200, (await q('select revenue::float,cogs::float,expenses::float,profit::float from pnl($1,$2,$3)', [o, P.get('from'), P.get('to')]))[0]];
        } return [404, { error: 'not found' }]; });
      send(out[0], out[1], out[2]);
    } catch (e) { send(400, { error: e.message }); } };
}
export async function start(port = 3000) { const srv = http.createServer(await makeHandler()); await new Promise(r => srv.listen(port, r)); return srv; }
