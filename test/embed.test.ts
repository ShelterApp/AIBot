// The add-on partners paste into their sites. These guard its safety promises.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const embed = readFileSync(join(root, 'public/embed.js'), 'utf8');
const page = readFileSync(join(root, 'public/index.html'), 'utf8');
const server = readFileSync(join(root, 'src/server.ts'), 'utf8');

test('quick exit inside a partner site leaves the whole page, and only Ikoi can ask for it', () => {
  assert.match(page, /postMessage\('ikoi-quick-exit'/);
  assert.match(embed, /e\.origin === home/);
  assert.match(embed, /e\.source === frame\.contentWindow/);
  assert.match(embed, /window\.location\.replace\(/);   // replace, so "back" doesn't return to the page
});

test('the add-on never reads the partner page or sends anything from it', () => {
  assert.doesNotMatch(embed, /fetch\(|XMLHttpRequest|document\.cookie|localStorage|sessionStorage|innerHTML/);
  assert.match(embed, /referrerpolicy', 'no-referrer'/);
});

test('the server hands out the add-on file', () => {
  assert.match(server, /path === '\/embed\.js'/);
});
