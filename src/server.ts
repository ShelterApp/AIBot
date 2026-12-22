// Local server for trying the assistant. Privacy: conversations are never written to
// disk or logs. The chat history lives only in the person's browser tab and is sent
// with each message, so the server keeps nothing between requests. The one exception is
// feedback a person chooses to send (see feedback.ts), and their chat only if they tick the box.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { loadListings } from './listings.ts';
import { respond } from './bot.ts';
import { cleanFeedback, saveFeedback, makeLimiter } from './feedback.ts';

// Files are found from this folder, not from wherever the server was started.
const ROOT = join(import.meta.dirname, '..');
const fromRoot = (p: string) => (isAbsolute(p) ? p : join(ROOT, p));

if (existsSync(fromRoot('.env'))) process.loadEnvFile(fromRoot('.env'));

const PORT = Number(process.env.PORT ?? 8787);
// Real listings come from LISTINGS_PATH (set in .env), then the checked listings the
// resource tool keeps in resource-tool/audit_results/, otherwise the fake demo listings.
const source = [process.env.LISTINGS_PATH, 'resource-tool/audit_results/inventory_master.json', 'data/sample-services.json']
  .filter((p): p is string => Boolean(p)).map(fromRoot).find(p => existsSync(p)) ?? fromRoot('data/sample-services.json');
const listings = loadListings(source);
console.log(`Loaded ${listings.length} listings from ${source}`);

const FEEDBACK_DIR = fromRoot(process.env.FEEDBACK_DIR ?? 'feedback');
const feedbackAllowed = makeLimiter();

const page = () => readFileSync(fromRoot('public/index.html'));

// The page needs only itself. 'unsafe-inline' covers its one inline script and style; no
// frame-ancestors rule, so an area partner can still place the chat on its own site.
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self), geolocation=(self), camera=()',
};

const server = createServer(async (req, res) => {
  try {
    // Shared links often carry tags like ?fbclid=, so only the path counts.
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if ((req.method === 'GET' || req.method === 'HEAD') && (path === '/' || path === '/index.html')) {
      res.writeHead(200, PAGE_HEADERS).end(req.method === 'HEAD' ? undefined : page());
      return;
    }
    // The add-on script partners paste into their own sites (see public/embed.js).
    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/embed.js') {
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'public, max-age=3600',
      }).end(req.method === 'HEAD' ? undefined : readFileSync(fromRoot('public/embed.js')));
      return;
    }
    if (req.method === 'POST' && path === '/api/chat') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 50_000) { res.writeHead(413).end(); return; }
      }
      let parsed: any;
      try { parsed = JSON.parse(body); } catch { res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Please send the message again.' })); return; }
      const { messages, state, hour, coords } = parsed && typeof parsed === 'object' ? parsed : {} as any;
      const history = (Array.isArray(messages) ? messages : [])
        .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .map((m: any) => ({ role: m.role, content: m.content.slice(0, 1000) }));
      const out = await respond(listings, history, {
        state,
        hour: Number.isInteger(hour) && hour >= 0 && hour < 24 ? hour : undefined,
        coords: coords && typeof coords === 'object' && Number.isFinite(coords.lat) && Number.isFinite(coords.lon) ? { lat: +coords.lat, lon: +coords.lon } : undefined,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
      return;
    }
    if (req.method === 'POST' && path === '/api/feedback') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 60_000) { res.writeHead(413).end(); return; }
      }
      const json = (code: number, out: object) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
      if (!feedbackAllowed()) return void json(429, { error: 'Too many sends right now. Please try again in a minute.' });
      const entry = cleanFeedback(JSON.parse(body));
      if ('error' in entry) return void json(400, entry);
      if (!saveFeedback(FEEDBACK_DIR, entry)) return void json(507, { error: 'Feedback is full for now. Please tell the team another way.' });
      return void json(200, { ok: true });
    }
    res.writeHead(404).end();
  } catch (e) {
    // One bad request never takes the server down for everyone else.
    console.error('request error:', (e as Error).message);   // the error only, never the message text
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Something went wrong. Please try again.' }));
  }
});
server.listen(PORT, () => {
  const address = server.address();
  console.log(`ShelterApp assistant: http://localhost:${typeof address === 'object' && address ? address.port : PORT}`);
});
