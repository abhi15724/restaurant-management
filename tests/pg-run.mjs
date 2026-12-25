// Runs migrate + the full API suite against a REAL Postgres (embedded binaries). Must not run as root.
import EmbeddedPostgres from 'embedded-postgres'; import { execSync } from 'child_process'; import fs from 'fs';
const dir = '/tmp/pgtest-' + process.pid, pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port: 54329, persistent: false }); let code = 0;
await pg.initialise(); await pg.start(); await pg.createDatabase('app');
try { const env = { ...process.env, DATABASE_URL: 'postgres://postgres:pw@localhost:54329/app', SEED_DEMO: '1', AUTO_MIGRATE: '1' }; // no manual migrate: the server must create the tables itself
  execSync('node tests/api.test.mjs', { env, stdio: 'inherit' });
  // A leaked session-level advisory lock (what the pooler used to leave behind) must not hang a later start:
  const { default: pgc } = await import('pg'), c = new pgc.Client({ connectionString: env.DATABASE_URL }); await c.connect(); await c.query('select pg_advisory_lock(7342)');
  const t0 = Date.now(); execSync(`node -e "import('./migrate.mjs').then(m=>m.migrate(process.env.DATABASE_URL)).then(()=>process.exit(0))"`, { env, stdio: 'inherit', timeout: 20000 });
  console.log(Date.now() - t0 < 8000 ? 'PASS migrate does not wait on a leaked lock (' + (Date.now() - t0) + ' ms)' : 'FAIL migrate was slow'); await c.end(); } catch { code = 1; } finally { await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
process.exit(code);
