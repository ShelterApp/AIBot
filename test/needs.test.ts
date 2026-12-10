// Something specific, like a shower, laundry, an ID, or a dentist, is matched exactly, so
// "laundry in Seattle" never lists a money-help office and four clinics (December 9, 2026).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findSpecific } from '../src/needs.ts';

test('recognizes the most common specific needs, in everyday words', () => {
  const cases: [string, string][] = [
    ['where can I take a shower in Los Angeles', 'shower'], ['laundry in Seattle', 'laundry'], ['where can I charge my phone in Chicago', 'charging'],
    ['I need a phone charger', 'charging'], ['I need a free phone', 'phone'], ['I need a mailing address in Seattle', 'mail'],
    ['I lost my ID, how do I get a new one in Houston', 'id'], ['I need a bathroom in San Diego', 'restroom'],
    ['I need a coat and blankets in Seattle', 'clothes'], ['where can I store my stuff in Seattle', 'storage'],
    ['transportation, I need a bus pass in Chicago', 'transport'], ['I am getting evicted, I need help with rent in Chicago', 'rent'],
    ['how do I get food stamps in Atlanta', 'benefits'], ['I need water in Phoenix', 'water'], ["I am thirsty and it's late at night", 'water'],
    ['my tooth hurts really bad, need a dentist in Los Angeles', 'dental'], ['I need to talk to someone about my mental health in Miami', 'mental'],
    ['necesito una ducha', 'shower'], ['necesito ropa para mi hijo', 'clothes'],
  ];
  for (const [text, key] of cases) assert.equal(findSpecific(text)?.key, key, text);
});

test('does not see a specific need where there is none', () => {
  for (const t of ['I need a bed tonight', 'I got evicted last month', "id like some food", 'I need food in Idaho', 'I am in Seattle', 'I need a doctor', 'I need help',
    "I'm by the corner store on 5th", 'I need a toothbrush', "I'm in charge of my kids", "I'm depressed", 'I have a phone'])
    assert.equal(findSpecific(t), undefined, t);
});
