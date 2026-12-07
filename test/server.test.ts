// The web server, started the way someone else might start it: from another folder,
// on a spare port, with the AI model switched off.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const serverFile = resolve('src/server.ts');
let child: ChildProcess;
let base = '';
let startup = '';

before(async () => {
  child = spawn(process.execPath, [serverFile], {
    cwd: mkdtempSync(join(tmpdir(), 'ikoi-elsewhere-')),
    env: { ...process.env, PORT: '0', LLM_BASE_URL: 'http://127.0.0.1:9/v1' },
  });
  base = await new Promise<string>((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`server did not start: ${startup}`)), 20000);
    child.stdout!.on('data', d => {
      startup += d;
      const port = startup.match(/localhost:(\d+)/)?.[1];
      if (port && port !== '0') { clearTimeout(timer); done(`http://127.0.0.1:${port}`); }
    });
    child.stderr!.on('data', d => { startup += d; });
  });
});
after(() => child.kill());

test('started from another folder, it still finds its listings and its page', async () => {
  assert.doesNotMatch(startup, /Loaded 0 listings/);
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /I'm Ikoi/);
});

test('a shared link with a tracking tag still opens the page', async () => {
  const r = await fetch(base + '/?fbclid=abc123&utm_source=text');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /I'm Ikoi/);
});

test('the page answers a HEAD check, and nothing else is served', async () => {
  assert.equal((await fetch(base + '/', { method: 'HEAD' })).status, 200);
  for (const p of ['/.env', '/src/bot.ts', '/data/special-resources.json', '/nope']) assert.equal((await fetch(base + p)).status, 404, p);
});

test('the page carries security headers, and can still be placed on a partner site later', async () => {
  const h = (await fetch(base + '/')).headers;
  assert.match(h.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.doesNotMatch(h.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  assert.equal(h.get('x-content-type-options'), 'nosniff');
  assert.equal(h.get('referrer-policy'), 'no-referrer');
  assert.match(h.get('permissions-policy') ?? '', /microphone=\(self\)/);
});

test('an empty message gets an answer right away, without the AI', async () => {
  const started = Date.now();
  const r = await fetch(base + '/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: '   ' }] }) });
  assert.equal(r.status, 200);
  assert.match((await r.json()).reply, /Are you looking for shelter/);
  assert.ok(Date.now() - started < 3000);
});

test('the server is still running after all of that', async () => {
  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal(child.exitCode, null);
});
