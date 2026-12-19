import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cleanFeedback, saveFeedback, makeLimiter, MAX_FILE_BYTES } from '../src/feedback.ts';

const chat = [{ role: 'user', content: 'shelter in Seattle' }, { role: 'assistant', content: 'Here are places for shelter.' }];

test('feedback needs words, unless it is a thumbs up', () => {
  assert.deepEqual(cleanFeedback({ text: '   ' }), { error: 'Please type your feedback first.' });
  assert.deepEqual(cleanFeedback({ rating: 'down' }), { error: 'Please type your feedback first.' });
  const up = cleanFeedback({ rating: 'up', reply: 'Here are places.' });
  assert.ok(!('error' in up));
  assert.equal(up.rating, 'up');
  assert.equal(up.reply, 'Here are places.');
});

test('the chat is saved only when the box is ticked', () => {
  const off = cleanFeedback({ text: 'Wrong hours', chat });
  assert.ok(!('error' in off)); assert.equal(off.chat, null);
  const notTrue = cleanFeedback({ text: 'Wrong hours', includeChat: 'yes', chat });
  assert.ok(!('error' in notTrue)); assert.equal(notTrue.chat, null);
  const on = cleanFeedback({ text: 'Wrong hours', includeChat: true, chat });
  assert.ok(!('error' in on)); assert.deepEqual(on.chat, chat);
});

test('feedback is trimmed to safe sizes and odd values are dropped', () => {
  const e = cleanFeedback({
    text: 'x'.repeat(5000), name: 'n'.repeat(200), rating: 'great', includeChat: true,
    chat: [...Array(50)].map((_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'y'.repeat(3000) })).concat([{ role: 'system', content: 'z' } as any]),
  }, new Date('2026-12-11T12:00:00Z'));
  assert.ok(!('error' in e));
  assert.equal(e.text.length, 2000);
  assert.equal(e.name.length, 60);
  assert.equal(e.rating, null);
  assert.equal(e.chat!.length, 29);   // the last 30 lines, minus the one that wasn't from the person or Ikoi
  assert.ok(e.chat!.every(m => m.content.length === 1000));
  assert.equal(e.time, '2026-12-11T12:00:00.000Z');
  assert.ok('error' in cleanFeedback(null));
});

test('feedback is added as one line each, and stops when the file is too big', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ikoi-fb-'));
  try {
    const one = cleanFeedback({ text: 'First' }); const two = cleanFeedback({ text: 'Second', name: 'Sam' });
    assert.ok(!('error' in one) && !('error' in two));
    assert.equal(saveFeedback(join(dir, 'feedback'), one), true);
    assert.equal(saveFeedback(join(dir, 'feedback'), two), true);
    const lines = readFileSync(join(dir, 'feedback', 'feedback.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(lines.map(l => l.text), ['First', 'Second']);
    assert.equal(lines[1].name, 'Sam');
    writeFileSync(join(dir, 'feedback', 'feedback.jsonl'), 'x'.repeat(MAX_FILE_BYTES + 1));
    assert.equal(saveFeedback(join(dir, 'feedback'), one), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the send limit allows a burst, then waits a minute', () => {
  let now = 0;
  const ok = makeLimiter(3, () => now);
  assert.deepEqual([ok(), ok(), ok(), ok()], [true, true, true, false]);
  now = 61_000;
  assert.equal(ok(), true);
});
