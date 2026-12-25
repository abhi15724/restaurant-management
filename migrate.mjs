// Apply db/migrations to a real Postgres. Creates the app_user role the API switches into per request. Safe to re-run.
// Works through Supabase's transaction pooler: no session-level locks (they leak on pooled connections and hang later starts).
import pg from 'pg'; import fs from 'fs'; import { pathToFileURL } from 'url';
export async function migrate(url) {
  const c = new pg.Client({ connectionString: url, ssl: process.env.PG_SSL_NO_VERIFY ? { rejectUnauthorized: false } : undefined }); await c.connect();
  const files = fs.readdirSync('db/migrations').sort(), applied = async () => { try { return new Set((await c.query('select name from schema_migrations')).rows.map(r => r.name)); } catch { return new Set(); } };
  try {
    let have = await applied(); if (files.every(f => have.has(f))) return; // fast path: nothing to do, no locks, no writes
    await c.query('begin');
    await c.query("set local lock_timeout = '8s'"); await c.query('select pg_advisory_xact_lock(7342)'); // released automatically at commit/rollback; serializes concurrent cold starts
    await c.query('create table if not exists schema_migrations(name text primary key)'); await c.query('alter table schema_migrations enable row level security'); // bookkeeping only; the owner role bypasses it
    await c.query("do $$ begin if not exists (select 1 from pg_roles where rolname='app_user') then create role app_user nologin; end if; end $$"); await c.query('grant app_user to current_user');
    have = await applied();
    for (const f of files) { if (have.has(f)) continue; await c.query(fs.readFileSync('db/migrations/' + f, 'utf8')); await c.query('insert into schema_migrations values ($1)', [f]); console.log('applied', f); }
    // Supabase exposes the public schema through its Data API: close that door, the API server is the only client.
    await c.query('revoke execute on all functions in schema public from public');
    await c.query("do $$ begin if exists (select 1 from pg_roles where rolname='anon') then execute 'revoke all on all tables in schema public from anon, authenticated'; execute 'revoke all on all functions in schema public from anon, authenticated'; end if; end $$");
    await c.query('grant usage on schema public to app_user; grant all on all tables in schema public to app_user; grant all on all sequences in schema public to app_user; grant execute on all functions in schema public to app_user');
    await c.query('commit');
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { await c.end(); } }
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await migrate(process.env.DATABASE_URL);
