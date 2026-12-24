// In-browser mode, run in Node with an in-memory PGlite: same routes and SQL, no server, no login.
import assert from 'assert/strict'; import fs from 'fs'; import { PGlite } from '@electric-sql/pglite'; import { handle, seedDemo } from '../shared/routes.mjs'; import { makeLocal } from '../shared/local-core.mjs';
const migrations = fs.readdirSync('db/migrations').sort().map(name => ({ name, sql: fs.readFileSync('db/migrations/' + name, 'utf8') }));
const L = await makeLocal({ PGlite, handle, seedDemo, migrations, dbUrl: 'memory://' });
const call = async (p, method = 'GET', body) => { const r = await L(p, { method, body: body && JSON.stringify(body) }); return [r.status, r.headers.get('content-type').includes('csv') ? await r.text() : await r.json()]; };
let pass = 0, fail = 0; const t = async (n, f) => { try { await f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, '-', e.message); } };
const menu = (await call('/api/menu'))[1], O = menu.outlet.id, id = n => menu.items.find(i => i.name === n).id;
await t('local config + demo menu', async () => { assert.equal((await call('/api/config'))[1].local_mode, true); assert.equal(menu.items.length, 2); });
await t('POS bill: GST 294, invoice D-0001; P&L 280 - 50', async () => {
  const b = (await call('/api/bills', 'POST', { outlet: O, client_id: crypto.randomUUID(), mode: 'cash', items: [{ menu_item_id: id('Paneer Tikka'), qty: 1 }, { menu_item_id: id('Naan'), qty: 2 }] }))[1]; assert.deepEqual([b.invoice_no, b.total], ['D-0001', 294]);
  const p = (await call(`/api/pnl?outlet=${O}&from=2000-01-01&to=2100-01-01`))[1]; assert.deepEqual([p.revenue, p.cogs], [280, 50]); });
await t('inventory, staff, payroll, expenses', async () => {
  const ing = (await call('/api/ingredients', 'POST', { outlet: O, name: 'onion', unit: 'kg' }))[1].id; await call('/api/purchases', 'POST', { outlet: O, ingredient_id: ing, qty: 10, cost: 200 });
  assert.equal((await call(`/api/ingredients?outlet=${O}`))[1].find(i => i.name === 'onion').stock, 10);
  const s = (await call('/api/staff', 'POST', { outlet: O, name: 'Ravi', monthly_salary: 26000, pf_pct: 12 }))[1].id; await call('/api/attendance', 'POST', { outlet: O, staff_id: s, day: '2026-11-02' });
  assert.equal((await call('/api/payroll', 'POST', { outlet: O, month: '2026-11' }))[1].gross, 1000); assert.equal((await call('/api/expenses', 'POST', { outlet: O, category: 'rent', amount: 100 }))[0], 200); });
await t('table tab: KOT ticket, then settle and invoice', async () => {
  assert.equal((await call('/api/tabs/items', 'POST', { outlet: O, label: 'T1', items: [{ menu_item_id: id('Naan'), qty: 2 }] }))[1].kot_no, 1);
  assert.equal((await call(`/api/tickets?outlet=${O}`))[1].length, 1);
  const s = (await call('/api/tabs/settle', 'POST', { outlet: O, label: 'T1', client_id: crypto.randomUUID(), mode: 'upi' }))[1]; assert.deepEqual([s.invoice_no, s.total], ['D-0002', 84]);
  assert.equal((await call(`/api/invoice?outlet=${O}&id=${s.id}`))[1].items.length, 1); });
await t('GST csv; guest/QR features are online-only', async () => {
  assert.match((await call(`/api/gst.csv?outlet=${O}&from=2000-01-01&to=2100-01-01`))[1], /^date,invoices,taxable,cgst,sgst,total/);
  assert.equal((await call('/api/public/menu?t=x'))[0], 400); assert.deepEqual((await call('/api/tables'))[1], []); assert.equal((await call('/api/tables', 'POST', { outlet: O, label: 'T1' }))[0], 400); });
console.log(`passed ${pass}, failed ${fail}`); process.exit(fail ? 1 : 0);
