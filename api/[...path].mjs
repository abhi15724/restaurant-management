// Vercel serverless entry: every /api/* request lands here (static pages are served from /public).
import { makeHandler } from '../server.mjs';
let handler;
export default async function (req, res) {
  try { handler ||= await makeHandler(); }
  catch (e) { res.statusCode = 500; res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ error: ('Server not configured: ' + e.message).slice(0, 200) })); }
  return handler(req, res); }
