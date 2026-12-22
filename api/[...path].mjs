// Vercel serverless entry: every /api/* request lands here (static pages are served from /public).
import { makeHandler } from '../server.mjs';
let handler;
export default async function (req, res) { handler ||= await makeHandler(); return handler(req, res); }
