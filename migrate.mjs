// Apply db/migrations to DATABASE_URL (real Postgres). Creates the app_user role the API switches into per request.
import pg from 'pg'; import fs from 'fs'; const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
await c.query('create table if not exists schema_migrations(name text primary key)');
await c.query("do $$ begin if not exists (select 1 from pg_roles where rolname='app_user') then create role app_user nologin; end if; end $$"); await c.query('grant app_user to current_user');
for (const f of fs.readdirSync('db/migrations').sort()) { if ((await c.query('select 1 from schema_migrations where name=$1', [f])).rowCount) continue;
  await c.query('begin'); await c.query(fs.readFileSync('db/migrations/' + f, 'utf8')); await c.query('insert into schema_migrations values ($1)', [f]); await c.query('commit'); console.log('applied', f); }
// Supabase exposes the public schema through its Data API: close that door, the API server is the only client.
await c.query('revoke execute on all functions in schema public from public');
await c.query("do $$ begin if exists (select 1 from pg_roles where rolname='anon') then execute 'revoke all on all tables in schema public from anon, authenticated'; execute 'revoke all on all functions in schema public from anon, authenticated'; end if; end $$");
await c.query('grant usage on schema public to app_user; grant all on all tables in schema public to app_user; grant all on all sequences in schema public to app_user; grant execute on all functions in schema public to app_user'); await c.end();
