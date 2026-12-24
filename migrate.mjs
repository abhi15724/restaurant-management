// Apply db/migrations to a real Postgres. Creates the app_user role the API switches into per request. Safe to re-run.
import pg from 'pg'; import fs from 'fs'; import { pathToFileURL } from 'url';
export async function migrate(url) {
  const c = new pg.Client({ connectionString: url, ssl: process.env.PG_SSL_NO_VERIFY ? { rejectUnauthorized: false } : undefined }); await c.connect();
  try { await c.query('select pg_advisory_lock(7342)'); // serialize concurrent cold starts
    await c.query('create table if not exists schema_migrations(name text primary key)'); await c.query('alter table schema_migrations enable row level security'); // bookkeeping only; the owner role bypasses it
    await c.query("do $$ begin if not exists (select 1 from pg_roles where rolname='app_user') then create role app_user nologin; end if; end $$"); await c.query('grant app_user to current_user');
    for (const f of fs.readdirSync('db/migrations').sort()) { if ((await c.query('select 1 from schema_migrations where name=$1', [f])).rowCount) continue;
      await c.query('begin'); await c.query(fs.readFileSync('db/migrations/' + f, 'utf8')); await c.query('insert into schema_migrations values ($1)', [f]); await c.query('commit'); console.log('applied', f); }
    // Supabase exposes the public schema through its Data API: close that door, the API server is the only client.
    await c.query('revoke execute on all functions in schema public from public');
    await c.query("do $$ begin if exists (select 1 from pg_roles where rolname='anon') then execute 'revoke all on all tables in schema public from anon, authenticated'; execute 'revoke all on all functions in schema public from anon, authenticated'; end if; end $$");
    await c.query('grant usage on schema public to app_user; grant all on all tables in schema public to app_user; grant all on all sequences in schema public to app_user; grant execute on all functions in schema public to app_user');
  } finally { await c.end(); } }
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await migrate(process.env.DATABASE_URL);
