// The chat page itself: things that must hold whatever the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync('public/index.html', 'utf8');

test('the microphone starts hidden and only appears where the browser can listen', () => {
  assert.match(page, /<button id="mic" type="button" hidden /);
  assert.match(page, /if \(speechTool\(\)\) \{ mic\.hidden = false;/);
});

test('the first use of the microphone says where the sound may go', () => {
  assert.match(page, /it may send the sound to Google, Apple, or Microsoft to do that\. I don't save it\./);
});

test('replies are never read aloud on their own', () => {
  const script = page.split('<script>')[1];
  const speaks = script.match(/speechSynthesis\.speak\(/g) ?? [];
  assert.equal(speaks.length, 1);   // only inside the "Read aloud" button's click
  assert.match(script, /s\.onclick = \(\) => \{ speechSynthesis\.cancel\(\); speechSynthesis\.speak\(/);
});

test('a long conversation never grows past the size limit', () => {
  assert.match(page, /messages: history\.slice\(-30\)/);
});

test('messages go one at a time, in order, even when tapped quickly', () => {
  assert.match(page, /queue = queue\.then\(\(\) => sendNow\(text\)\)/);
});

test('on a phone, the box, microphone and Send stay on one row', () => {
  assert.match(page, /\.controls \{[^}]*flex-wrap:nowrap/);
  assert.match(page, /<div class="controls">/);
});

test('small links are big enough to tap', () => {
  assert.match(page, /\.help a \{[^}]*padding:/);
  assert.match(page, /\.speak, #loc, #clear \{[^}]*min-height:24px/);
});

test('the Call link uses the checked number from the server', () => {
  assert.match(page, /l\.tel \? link\(l\.tel, l\.phone\) : l\.phone/);
});

test('clearing the chat or leaving stops the microphone', () => {
  assert.match(page, /getElementById\('clear'\)\.onclick = \(\) => \{ stopListening\(\);/);
  assert.match(page, /getElementById\('exit'\)\.onclick = \(\) => \{ stopListening\(\);/);
});
