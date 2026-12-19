// Feedback from testers. This is the one thing the helper saves, and only because the person
// chose to send it. What they typed in the chat is saved only if they ticked "Include this chat".
// Saved as one line per entry in feedback/feedback.jsonl, a folder git ignores.
import { appendFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type FeedbackLine = { role: 'user' | 'assistant'; content: string };
export type Feedback = {
  time: string;
  rating: 'up' | 'down' | null;
  text: string;
  name: string;
  reply: string;              // Ikoi's last reply, its own words
  chat: FeedbackLine[] | null; // only when the person ticked "Include this chat"
};

const MAX_TEXT = 2000, MAX_NAME = 60, MAX_REPLY = 2000, MAX_LINES = 30, MAX_LINE = 1000;
export const MAX_FILE_BYTES = 5_000_000;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Turns whatever was sent into a clean entry, or says why it can't be saved.
export function cleanFeedback(body: unknown, now = new Date()): Feedback | { error: string } {
  const b = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const rating = b.rating === 'up' || b.rating === 'down' ? b.rating : null;
  const text = str(b.text, MAX_TEXT);
  if (!text && rating !== 'up') return { error: 'Please type your feedback first.' };
  const chat = b.includeChat === true && Array.isArray(b.chat)
    ? b.chat.slice(-MAX_LINES)
        .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .map((m: any) => ({ role: m.role, content: m.content.slice(0, MAX_LINE) }))
    : null;
  return { time: now.toISOString(), rating, text, name: str(b.name, MAX_NAME), reply: str(b.reply, MAX_REPLY), chat };
}

export function saveFeedback(dir: string, entry: Feedback): boolean {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'feedback.jsonl');
  if (existsSync(file) && statSync(file).size > MAX_FILE_BYTES) return false;   // a runaway sender can't fill the disk
  appendFileSync(file, JSON.stringify(entry) + '\n');
  return true;
}

// At most this many sends a minute from everyone together, since the test link is open to anyone who has it.
export function makeLimiter(perMinute = 20, clock = () => Date.now()) {
  let times: number[] = [];
  return () => {
    const t = clock();
    times = times.filter(x => t - x < 60_000);
    if (times.length >= perMinute) return false;
    times.push(t);
    return true;
  };
}
