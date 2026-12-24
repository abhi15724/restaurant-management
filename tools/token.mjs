// Dev only: mint a token. JWT_SECRET=... node tools/token.mjs [user-uuid]  (default = seeded demo user)
import { SignJWT } from 'jose'; const k = new TextEncoder().encode(process.env.JWT_SECRET);
console.log(await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(process.argv[2] || '00000000-0000-0000-0000-0000000000d1').setExpirationTime('12h').sign(k));
