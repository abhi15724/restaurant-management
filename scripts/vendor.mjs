// Copies the in-browser engine, shared code and migrations into public/vendor (runs on every Vercel build).
import fs from 'fs'; const out = 'public/vendor'; fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
fs.cpSync('node_modules/@electric-sql/pglite/dist', out + '/pglite', { recursive: true, filter: f => !/\.(map|cjs|tar\.gz)$|\.d\.c?ts$/.test(f) });
for (const f of ['routes.mjs', 'local-core.mjs']) fs.copyFileSync('shared/' + f, `${out}/${f}`);
fs.writeFileSync(out + '/migrations.json', JSON.stringify(fs.readdirSync('db/migrations').sort().map(name => ({ name, sql: fs.readFileSync('db/migrations/' + name, 'utf8') }))));
console.log('vendor ready');
