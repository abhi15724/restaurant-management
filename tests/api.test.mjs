import { start } from '../server.mjs'; import assert from 'assert/strict'; import { SignJWT } from 'jose'; process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';
const tok = (u, s = process.env.JWT_SECRET) => new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(u).sign(new TextEncoder().encode(s)), DEMO = '00000000-0000-0000-0000-0000000000d1';
const srv = await start(0), B = 'http://localhost:' + srv.address().port, H = { 'content-type': 'application/json', authorization: 'Bearer ' + await tok(DEMO) };
let pass = 0, fail = 0; const t = async (n, f) => { try { await f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, '-', e.message); } };
const menu = await (await fetch(B + '/api/menu', { headers: H })).json(); const id = n => menu.items.find(i => i.name === n).id;
const bill = { client_id: crypto.randomUUID(), outlet: menu.outlet.id, mode: 'upi', items: [{ menu_item_id: id('Paneer Tikka'), qty: 1 }, { menu_item_id: id('Naan'), qty: 2 }] };
await t('401 without user', async () => assert.equal((await fetch(B + '/api/menu')).status, 401));
await t('bill 280 + 5% GST = 294', async () => { const j = await (await fetch(B + '/api/bills', { method: 'POST', headers: H, body: JSON.stringify(bill) })).json(); assert.deepEqual([j.invoice_no, j.total], ['D-0001', 294]); });
await t('same client_id resent (offline retry) creates no duplicate', async () => { const j = await (await fetch(B + '/api/bills', { method: 'POST', headers: H, body: JSON.stringify(bill) })).json(); assert.equal(j.invoice_no, 'D-0001'); });
await t('GST csv', async () => { const c = await (await fetch(`${B}/api/gst.csv?outlet=${menu.outlet.id}&from=2000-01-01&to=2100-01-01`, { headers: H })).text(); assert.match(c, /^date,invoices,taxable,cgst,sgst,total\n.*,1,280(\.00)?,7\.00,7\.00,294\.00$/); });
await t('static PWA served', async () => assert.match(await (await fetch(B + '/')).text(), /manifest/));
const HB = { 'content-type': 'application/json', authorization: 'Bearer ' + await tok('00000000-0000-0000-0000-0000000000b2') };
const post = (p, b, h = H) => fetch(B + '/api/' + p, { method: 'POST', headers: h, body: JSON.stringify({ outlet: menu.outlet.id, ...b }) }).then(async r => [r.status, await r.json()]);
await t('token signed with wrong secret rejected', async () => assert.equal((await fetch(B + '/api/menu', { headers: { authorization: 'Bearer ' + await tok(DEMO, 'x'.repeat(40)) } })).status, 401));
await t('other tenant: own org ok, sees none of demo data, cannot write to demo outlet', async () => {
  assert.equal((await post('org', { name: 'B', outlet_name: 'M', prefix: 'B' }, HB))[0], 200);
  assert.equal((await (await fetch(B + '/api/menu', { headers: HB })).json()).items.length, 0);
  assert.equal((await post('expenses', { category: 'x', amount: 1 }, HB))[0], 403);
  assert.deepEqual(await (await fetch(`${B}/api/ingredients?outlet=${menu.outlet.id}`, { headers: HB })).json(), []); });
await t('manager flow: stock, wastage, payroll, expenses, P&L', async () => {
  const ing = (await post('ingredients', { name: 'onion', unit: 'kg' }))[1].id;
  await post('purchases', { ingredient_id: ing, qty: 10, cost: 200 }); assert.equal((await post('wastage', { ingredient_id: ing, qty: 1 }))[0], 200);
  const l = (await (await fetch(`${B}/api/ingredients?outlet=${menu.outlet.id}`, { headers: H })).json()).find(i => i.name === 'onion'); assert.deepEqual([l.stock, l.avg_cost], [9, 20]);
  const s = (await post('staff', { name: 'Ravi', monthly_salary: 26000, pf_pct: 12 }))[1].id; await post('attendance', { staff_id: s, day: '2026-11-02' });
  assert.equal((await post('payroll', { month: '2026-11' }))[1].gross, 1000); await post('expenses', { category: 'rent', amount: 100 });
  const p = await (await fetch(`${B}/api/pnl?outlet=${menu.outlet.id}&from=2000-01-01&to=2100-01-01`, { headers: H })).json(); assert.deepEqual([p.revenue, p.cogs, p.expenses, p.profit], [280, 70, 1100, -890]); });
import { generateKeyPair, exportJWK } from 'jose'; import http from 'http';
await t('JWKS provider mode: asymmetric token accepted, HS256 rejected', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256'), jwk = { ...(await exportJWK(publicKey)), alg: 'RS256', kid: 'k1' };
  const js = http.createServer((_, r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ keys: [jwk] })); }); await new Promise(r => js.listen(0, r));
  process.env.JWKS_URL = `http://localhost:${js.address().port}/jwks`; const keep = process.env.JWT_SECRET; delete process.env.JWT_SECRET; process.env.QR_SECRET = 'qr-test-secret-qr-test-secret'; const s2 = await start(0); process.env.JWT_SECRET = keep; delete process.env.QR_SECRET; const B2 = 'http://localhost:' + s2.address().port;
  const good = await new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject(DEMO).sign(privateKey);
  assert.equal((await fetch(B2 + '/api/menu', { headers: { authorization: 'Bearer ' + good } })).status, 200);
  assert.equal((await fetch(B2 + '/api/menu', { headers: { authorization: 'Bearer ' + await tok(DEMO) } })).status, 401);
  const s4 = await start(0), B4 = 'http://localhost:' + s4.address().port; // both configured: each token type is checked with its own key
  assert.equal((await fetch(B4 + '/api/menu', { headers: { authorization: 'Bearer ' + good } })).status, 200); assert.equal((await fetch(B4 + '/api/menu', { headers: { authorization: 'Bearer ' + await tok(DEMO) } })).status, 200);
  assert.equal((await fetch(B4 + '/api/menu', { headers: { authorization: 'Bearer ' + await tok(DEMO, 'x'.repeat(40)) } })).status, 401); s4.close(); s2.close(); js.close(); delete process.env.JWKS_URL; });
await t('menu screen API: dish with recipe shows food cost', async () => {
  const on = (await (await fetch(`${B}/api/ingredients?outlet=${menu.outlet.id}`, { headers: H })).json()).find(i => i.name === 'onion');
  assert.equal((await post('menu-items', { name: 'Onion Rings', price: 100, recipe: [{ ingredient_id: on.id, qty: 0.2 }] }))[0], 200);
  const m = (await (await fetch(`${B}/api/menu-items?outlet=${menu.outlet.id}`, { headers: H })).json()).find(x => x.name === 'Onion Rings'); assert.deepEqual([m.price, m.food_cost], [100, 4]); });
await t('config endpoint is public', async () => assert.equal((await fetch(B + '/api/config')).status, 200));
const tokE = (u, email, ver = true) => new SignJWT({ email, email_verified: ver }).setProtectedHeader({ alg: 'HS256' }).setSubject(u).sign(new TextEncoder().encode(process.env.JWT_SECRET));
const HC = { 'content-type': 'application/json', authorization: 'Bearer ' + await tokE('00000000-0000-0000-0000-0000000000c1', 'Cook@X.in') };
const get = (p, h = H) => fetch(`${B}/api/${p}${p.includes('?') ? '&' : '?'}outlet=${menu.outlet.id}`, { headers: h }).then(async r => [r.status, await r.json()]);
await t('edit recipe, delete dish; deleted dish cannot be billed or listed', async () => {
  const d = (await get('menu-items'))[1].find(x => x.name === 'Onion Rings'), on = d.recipe[0].ingredient_id;
  await fetch(B + '/api/menu-items', { method: 'PUT', headers: H, body: JSON.stringify({ outlet: menu.outlet.id, id: d.id, name: 'Onion Rings', price: 120, recipe: [{ ingredient_id: on, qty: 0.5 }] }) });
  const e = (await get('menu-items'))[1].find(x => x.name === 'Onion Rings'); assert.deepEqual([e.price, e.food_cost], [120, 10]);
  await fetch(B + '/api/menu-items', { method: 'DELETE', headers: H, body: JSON.stringify({ outlet: menu.outlet.id, id: d.id }) });
  assert.equal((await get('menu-items'))[1].some(x => x.name === 'Onion Rings'), false);
  const b = await post('bills', { client_id: crypto.randomUUID(), items: [{ menu_item_id: d.id, qty: 1 }], mode: 'cash' }); assert.equal(b[0], 400); assert.match(b[1].error, /unavailable/); });
await t('invite chef by email: joins on login, kitchen only', async () => {
  assert.equal((await post('invites', { email: 'cook@x.in', role: 'chef' }))[0], 200);
  assert.equal((await (await fetch(B + '/api/invites/accept', { method: 'POST', headers: HC, body: '{}' })).json()).joined, 1);
  assert.equal((await (await fetch(B + '/api/me', { headers: HC })).json()).role, 'chef');
  assert.equal((await post('bills', { client_id: crypto.randomUUID(), items: [{ menu_item_id: id('Naan'), qty: 1 }], mode: 'cash' }, HC))[0], 403);
  assert.equal((await post('expenses', { category: 'x', amount: 1 }, HC))[0], 403); });
await t('per-device invoice series, replay-safe, shared series untouched', async () => {
  const code = (await post('devices', {}))[1].code, mk = (c, n) => post('bills', { client_id: c, items: [{ menu_item_id: id('Naan'), qty: 1 }], mode: 'cash', device: code, n }), c1 = crypto.randomUUID();
  assert.equal((await mk(c1, 7))[1].invoice_no, 'D-D1-00007'); assert.equal((await mk(c1, 7))[1].invoice_no, 'D-D1-00007');
  assert.equal((await post('bills', { client_id: crypto.randomUUID(), items: [{ menu_item_id: id('Naan'), qty: 1 }], mode: 'cash', device: 9, n: 1 }))[0], 400);
  assert.equal((await post('bills', { client_id: crypto.randomUUID(), items: [{ menu_item_id: id('Naan'), qty: 1 }], mode: 'cash' }))[1].invoice_no, 'D-0002'); });
await t('kitchen board: chef advances ticket until served', async () => {
  const k = (await get('kot', HC))[1], o = k.find(x => x.invoice_no === 'D-0001'); assert.deepEqual(o.items.map(i => i.name).sort(), ['Naan', 'Paneer Tikka']);
  await post('kot/status', { order_id: o.id, status: 'ready' }, HC); assert.equal((await get('kot', HC))[1].find(x => x.id === o.id).kot_status, 'ready');
  await post('kot/status', { order_id: o.id, status: 'served' }, HC); assert.equal((await get('kot', HC))[1].some(x => x.id === o.id), false); });
await t('invite security: unverified email cannot claim by email; single-use code works once', async () => {
  const HU = { 'content-type': 'application/json', authorization: 'Bearer ' + await tokE('00000000-0000-0000-0000-0000000000c2', 'sneaky@x.in', false) };
  const inv = await post('invites', { email: 'sneaky@x.in', role: 'cashier' }); assert.equal(inv[0], 200);
  assert.equal((await (await fetch(B + '/api/invites/accept', { method: 'POST', headers: HU, body: '{}' })).json()).joined, 0);
  assert.deepEqual(await (await fetch(B + '/api/me', { headers: HU })).json(), {});
  const red = c => (h) => fetch(B + '/api/invites/redeem', { method: 'POST', headers: h, body: JSON.stringify({ code: c }) });
  assert.equal((await (await red(inv[1].code)(HU)).json()).role, 'cashier');
  const H4 = { 'content-type': 'application/json', authorization: 'Bearer ' + await tokE('00000000-0000-0000-0000-0000000000c4', 'x@x.in') };
  assert.equal((await red(inv[1].code)(H4)).status, 400); });
await t('table tab: two KOTs, kitchen status, manager void, settle once', async () => {
  const tk = (label, items, h = H) => post('tabs/items', { label, items }, h);
  assert.equal((await tk('T5', [{ menu_item_id: id('Paneer Tikka'), qty: 1 }, { menu_item_id: id('Naan'), qty: 2 }]))[1].kot_no, 1);
  const k2 = (await tk('T5', [{ menu_item_id: id('Naan'), qty: 1 }]))[1]; assert.equal(k2.kot_no, 2);
  assert.deepEqual((await get('tab?label=T5'))[1].map(x => [x.name, x.qty]), [['Naan', 3], ['Paneer Tikka', 1]]);
  const ts = (await get('tickets', HC))[1]; assert.equal(ts.length, 2); assert.equal(ts[0].label, 'T5');
  assert.equal((await post('tickets/status', { ticket_id: ts[0].id, status: 'ready' }, HC))[0], 200);
  assert.equal((await post('tickets/void', { ticket_id: k2.id, reason: 'guest left' }, HC))[0], 403);
  assert.equal((await post('tickets/void', { ticket_id: k2.id, reason: 'guest left' }))[0], 200);
  assert.deepEqual((await get('tab?label=T5'))[1].map(x => [x.name, x.qty]), [['Naan', 2], ['Paneer Tikka', 1]]);
  assert.equal((await post('tabs/settle', { label: 'T5', client_id: crypto.randomUUID(), mode: 'upi' }, HC))[0], 403);
  const c = crypto.randomUUID(), a = (await post('tabs/settle', { label: 'T5', client_id: c, mode: 'upi' })), b = (await post('tabs/settle', { label: 'T5', client_id: c, mode: 'upi' }));
  assert.deepEqual([a[1].invoice_no, a[1].total, b[1].id === a[1].id], ['D-0003', 294, true]);
  assert.equal((await get('tickets', HC))[1].length, 0); });
await t('GST invoice: settings validated, invoice shows GSTIN and split, gap report', async () => {
  const put = b => fetch(B + '/api/settings', { method: 'PUT', headers: H, body: JSON.stringify({ outlet: menu.outlet.id, gst_rate: 5, ...b }) });
  assert.equal((await put({ gstin: 'BADGSTIN' })).status, 400); assert.equal((await put({ legal_name: 'Demo Cafe LLP', address: 'Nagpur', gstin: '27ABCDE1234F1Z5', fssai: '12345678901234' })).status, 200);
  const bid = (await (await fetch(`${B}/api/bills`, { method: 'POST', headers: H, body: JSON.stringify({ outlet: menu.outlet.id, client_id: crypto.randomUUID(), items: [{ menu_item_id: id('Paneer Tikka'), qty: 1 }, { menu_item_id: id('Naan'), qty: 2 }], mode: 'cash' }) })).json()).id;
  const inv = (await get('invoice?id=' + bid))[1];
  assert.deepEqual([inv.gstin, inv.items.length, inv.cgst, inv.sgst, inv.total], ['27ABCDE1234F1Z5', 2, 7, 7, 294]);
  assert.deepEqual((await get('invoice-gaps'))[1].map(x => x.missing), [1, 2, 3, 4, 5, 6]);
  assert.equal((await post('org', { name: 'Z', outlet_name: 'M', prefix: 'TOO-LONG!' }, HB))[0], 400); });
await t('QR ordering: guest order -> staff confirms -> kitchen shows table; tamper, rotate, limits', async () => {
  await fetch(B + '/api/settings', { method: 'PUT', headers: H, body: JSON.stringify({ outlet: menu.outlet.id, gst_rate: 5, guest_confirm: true }) });
  assert.ok((await post('tables', { label: 'T7' }))[1].id);
  const row = (await get('tables'))[1].find(x => x.label === 'T7'); assert.match(row.svg, /<svg/);
  const tokOf = r => new URL(r.url).searchParams.get('t'); let tok = tokOf(row);
  const pub = (p, b) => fetch(`${B}/api/public/${p}` + (b ? '' : '?t=' + tok), { method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify({ t: tok, ...b }) }).then(async r => [r.status, await r.json()]);
  const m = await pub('menu'); assert.equal(m[1].table, 'T7'); assert.ok(m[1].items.some(i => i.name === 'Naan'));
  const o1 = await pub('order', { items: [{ menu_item_id: id('Naan'), qty: 2 }] }); assert.deepEqual([o1[0], o1[1].r_confirmed], [200, false]);
  assert.equal((await get('tickets', HC))[1].some(x => x.label === 'T7'), false);
  const pend = (await get('live'))[1].find(x => x.label === 'T7').tickets.find(k => !k.confirmed);
  assert.equal((await post('tickets/confirm', { ticket_id: pend.id, ok: true }, HC))[0], 403);
  assert.equal((await post('tickets/confirm', { ticket_id: pend.id, ok: true }))[0], 200);
  assert.equal((await get('tickets', HC))[1].find(x => x.label === 'T7').items[0].name, 'Naan');
  assert.equal((await pub('order', { items: [{ menu_item_id: id('Paneer Tikka'), qty: 1 }] }))[1].r_confirmed, true);
  assert.equal((await get('tickets', HC))[1].filter(x => x.label === 'T7').length, 2); assert.equal((await pub('status'))[1].length, 2);
  assert.equal((await pub('bill', {}))[0], 200); assert.ok((await get('live'))[1].find(x => x.label === 'T7').bill_requested_at);
  assert.equal((await fetch(`${B}/api/public/menu?t=${tok.slice(0, -2)}xx`)).status, 404);
  assert.equal((await pub('order', { items: [{ menu_item_id: id('Naan'), qty: 99 }] }))[0], 400);
  await post('tables/rotate', { id: row.id }); assert.equal((await pub('menu'))[0], 400); tok = tokOf((await get('tables'))[1].find(x => x.label === 'T7')); assert.equal((await pub('menu'))[0], 200);
  assert.equal((await pub('order', { items: [{ menu_item_id: id('Naan'), qty: 1 }] }))[0], 200); const lim = await pub('order', { items: [{ menu_item_id: id('Naan'), qty: 1 }] }); assert.equal(lim[0], 400); assert.match(lim[1].error, /wait/); });
await t('settle blocked while guest orders await confirmation; rejected order is not billed', async () => {
  await post('tables', { label: 'T8' }); const tok = new URL((await get('tables'))[1].find(x => x.label === 'T8').url).searchParams.get('t');
  const r = await fetch(`${B}/api/public/order`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ t: tok, items: [{ menu_item_id: id('Naan'), qty: 1 }] }) }); assert.equal(r.status, 200);
  const s1 = await post('tabs/settle', { label: 'T8', client_id: crypto.randomUUID(), mode: 'cash' }); assert.equal(s1[0], 400); assert.match(s1[1].error, /pending/);
  const pend = (await get('live'))[1].find(x => x.label === 'T8').tickets[0]; assert.equal((await post('tickets/confirm', { ticket_id: pend.id, ok: false }))[0], 200);
  assert.match((await post('tabs/settle', { label: 'T8', client_id: crypto.randomUUID(), mode: 'cash' }))[1].error, /no items/); });
await t('UPI payment: QR for exact total to the restaurant VPA, staff confirm bills once; duplicate UTR, changed order, not-received', async () => {
  const sp = b => fetch(B + '/api/settings', { method: 'PUT', headers: H, body: JSON.stringify({ outlet: menu.outlet.id, gst_rate: 5, ...b }) });
  assert.equal((await sp({ upi_vpa: 'bad vpa' })).status, 400); assert.equal((await sp({ upi_vpa: 'democafe@okbank', legal_name: 'Demo Cafe LLP' })).status, 200);
  const guest = async (label, confirm = true) => { await post('tables', { label }); const tk = new URL((await get('tables'))[1].find(x => x.label === label).url).searchParams.get('t');
    const g = (p, b) => fetch(`${B}/api/public/${p}` + (b ? '' : '?t=' + tk), { method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify({ t: tk, ...b }) }).then(async r => [r.status, await r.json()]);
    await g('order', { items: [{ menu_item_id: id('Naan'), qty: 1 }] }); if (confirm) { const k = (await get('live'))[1].find(x => x.label === label).tickets[0]; await post('tickets/confirm', { ticket_id: k.id, ok: true }); } return g; };
  const live = async label => (await get('live'))[1].find(x => x.label === label), more = { items: [{ menu_item_id: id('Naan'), qty: 1 }] };
  const g11 = await guest('T11', false), early = await g11('pay', {}); assert.equal(early[0], 400); assert.match(early[1].error, /confirming/);
  const g9 = await guest('T9'), q9 = await g9('pay', {}); assert.equal(q9[0], 200); assert.equal(q9[1].amount, 42); assert.match(q9[1].svg, /<svg/);
  assert.match(q9[1].upi, /^upi:\/\/pay\?pa=democafe@okbank&pn=Demo%20Cafe%20LLP&am=42\.00&cu=INR&tn=Table%20T9&tr=[A-Z0-9]{12}$/);
  assert.equal((await g9('paid', { utr: '123456789012' }))[0], 200); assert.equal((await g9('payment'))[1].status, 'claimed');
  const p9 = (await live('T9')).payment.id; assert.equal((await post('payments/confirm', { payment_id: p9, ok: true }, HC))[0], 403);
  const cf = await post('payments/confirm', { payment_id: p9, ok: true }); assert.equal(cf[0], 200); assert.equal(cf[1].total, 42); assert.match(cf[1].invoice_no, /^D-\d{4}$/);
  assert.equal((await post('payments/confirm', { payment_id: p9, ok: true }))[0], 400); assert.equal((await g9('payment'))[1].status, 'confirmed'); assert.equal(await live('T9'), undefined);
  const g10 = await guest('T10'); await g10('pay', {}); const dup = await g10('paid', { utr: '123456789012' }); assert.equal(dup[0], 400); assert.match(dup[1].error, /already used/);
  assert.equal((await g10('paid', { utr: '999999999999' }))[0], 200); await g10('order', more);
  const p10 = (await live('T10')).payment.id, chg = await post('payments/confirm', { payment_id: p10, ok: true }); assert.equal(chg[0], 400); assert.match(chg[1].error, /changed/);
  assert.equal((await post('payments/confirm', { payment_id: p10, ok: false }))[0], 200); assert.equal((await g10('payment'))[1].status, 'cancelled'); });
await t('TEST MODE (AUTH_DISABLED=1): works without a token as the demo owner; normal mode still needs a token', async () => {
  process.env.AUTH_DISABLED = '1'; const s3 = await start(0); delete process.env.AUTH_DISABLED; const B3 = 'http://localhost:' + s3.address().port;
  assert.equal((await (await fetch(B3 + '/api/config')).json()).auth_disabled, true);
  const r = await fetch(B3 + '/api/menu'); assert.equal(r.status, 200); assert.equal((await r.json()).items.length, 2); s3.close();
  assert.equal((await fetch(B + '/api/menu')).status, 401); assert.equal((await (await fetch(B + '/api/config')).json()).auth_disabled, false); });
await t('guest order reaches the kitchen at once (default); counter sees the bill, prints it, marks paid', async () => {
  await fetch(B + '/api/settings', { method: 'PUT', headers: H, body: JSON.stringify({ outlet: menu.outlet.id, gst_rate: 5, guest_confirm: false, upi_vpa: 'democafe@okbank' }) });
  assert.equal((await get('settings'))[1].guest_confirm, false);
  await post('tables', { label: 'T12' }); const tk = new URL((await get('tables'))[1].find(x => x.label === 'T12').url).searchParams.get('t');
  const g = (p, b) => fetch(`${B}/api/public/${p}` + (b ? '' : '?t=' + tk), { method: b ? 'POST' : 'GET', headers: { 'content-type': 'application/json' }, body: b && JSON.stringify({ t: tk, ...b }) }).then(async r => [r.status, await r.json()]);
  const o = await g('order', { items: [{ menu_item_id: id('Paneer Tikka'), qty: 1 }, { menu_item_id: id('Naan'), qty: 2 }] }); assert.deepEqual([o[0], o[1].r_confirmed], [200, true]);
  assert.deepEqual((await get('tickets', HC))[1].find(x => x.label === 'T12').items.map(i => i.name).sort(), ['Naan', 'Paneer Tikka']);
  await g('bill', {}); const live = (await get('live'))[1].find(x => x.label === 'T12'); assert.deepEqual([live.total, !!live.bill_requested_at], [294, true]);
  const b = (await get('bill-preview?label=T12'))[1]; assert.deepEqual([b.subtotal, b.cgst, b.sgst, b.total, b.items.length], [280, 7, 7, 294, 2]);
  assert.equal((await get('bill-preview?label=T12', HC))[0], 403);
  const s = await post('tabs/settle', { label: 'T12', client_id: crypto.randomUUID(), mode: 'cash' }); assert.deepEqual([s[0], s[1].total], [200, 294]);
  assert.equal((await get('bill-preview?label=T12'))[0], 400); });
await t('Manager pages are separate static pages sharing mgr.js', async () => {
  for (const k of ['inventory', 'menu', 'team', 'settings', 'staff', 'accounts']) { const r = await fetch(`${B}/manager/${k}.html`); assert.equal(r.status, 200); assert.match(await r.text(), /src=\/mgr\.js/); }
  assert.equal((await fetch(B + '/mgr.js')).status, 200); assert.match(await (await fetch(B + '/admin.html')).text(), /manager\/inventory\.html/); });
await t('health: database reachable', async () => { const r = await fetch(B + '/api/health'); assert.equal(r.status, 200); assert.equal((await r.json()).ok, true); });
await t('adding a table without an outlet gives a clear message, not "forbidden"; wrong role names the role', async () => {
  const r = await fetch(B + '/api/tables', { method: 'POST', headers: H, body: JSON.stringify({ label: 'X1' }) }); assert.equal(r.status, 400); assert.match((await r.json()).error, /not finished loading/);
  const c = await post('tables', { label: 'X2' }, HC); assert.equal(c[0], 403); assert.match(c[1].error, /Your role \(chef\)/); });
await t('menu reports the restaurant name for the printable QR card', async () => assert.equal((await (await fetch(B + '/api/menu', { headers: H })).json()).outlet.org_name, 'Demo Cafe'));
await t('server accepts the flat form of nested paths (what the browser sends on Vercel)', async () => {
  assert.equal((await fetch(B + '/api/public__menu')).status, 404); // no table token -> reaches the guest route
  const row = (await get('tables'))[1].find(x => x.label === 'T7'); const r = await fetch(B + '/api/tables__rotate', { method: 'POST', headers: H, body: JSON.stringify({ outlet: menu.outlet.id, id: row.id }) }); assert.equal(r.status, 200); assert.equal((await r.json()).ok, 1);
  assert.equal((await fetch(`${B}/api/tickets?outlet=${menu.outlet.id}`, { headers: H })).status, 200); assert.equal((await fetch(`${B}/api/tabs__items`, { method: 'POST', headers: H, body: JSON.stringify({ outlet: menu.outlet.id, label: 'Z9', items: [] }) })).status, 400); });
await t('QR link is always a full https address, even if PUBLIC_URL was typed without it', async () => {
  const keep = process.env.PUBLIC_URL; process.env.PUBLIC_URL = ' mydhaba.vercel.app/ ';
  const u1 = (await get('tables'))[1][0].url; process.env.PUBLIC_URL = 'https://shop.example.in'; const u2 = (await get('tables'))[1][0].url; delete process.env.PUBLIC_URL; if (keep) process.env.PUBLIC_URL = keep;
  assert.match(u1, /^https:\/\/mydhaba\.vercel\.app\/order\.html\?t=/); assert.match(u2, /^https:\/\/shop\.example\.in\/order\.html\?t=/); });
await t('New QR and Remove use only POST /api/tables (the endpoint known to work on Vercel)', async () => {
  await post('tables', { label: 'Q1' }); const a = (await get('tables'))[1].find(x => x.label === 'Q1'); assert.equal((await post('tables', { label: 'Q1' }))[0], 200);
  const b = (await get('tables'))[1].find(x => x.label === 'Q1'); assert.notEqual(new URL(a.url).searchParams.get('t'), new URL(b.url).searchParams.get('t'));
  const pub = u => fetch(`${B}/api/public__menu?t=${new URL(u).searchParams.get('t')}`).then(r => r.status); assert.equal(await pub(a.url), 400); assert.equal(await pub(b.url), 200);
  assert.equal((await post('tables', { id: b.id, remove: true }))[0], 200); assert.equal((await get('tables'))[1].some(x => x.label === 'Q1'), false); });
console.log(`passed ${pass}, failed ${fail}`); srv.close(); process.exit(fail ? 1 : 0);
