// Runs migrate + the full API suite against a REAL Postgres (embedded binaries). Must not run as root.
import EmbeddedPostgres from 'embedded-postgres'; import { execSync } from 'child_process'; import fs from 'fs';
const dir = '/tmp/pgtest-' + process.pid, pg = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'pw', port: 54329, persistent: false }); let code = 0;
await pg.initialise(); await pg.start(); await pg.createDatabase('app');
try { const env = { ...process.env, DATABASE_URL: 'postgres://postgres:pw@localhost:54329/app', SEED_DEMO: '1', AUTO_MIGRATE: '1' }; // no manual migrate: the server must create the tables itself
  execSync('node tests/api.test.mjs', { env, stdio: 'inherit' }); } catch { code = 1; } finally { await pg.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
process.exit(code);
