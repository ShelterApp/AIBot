import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aboutImmigration, aboutPets, aboutRecovery, isRecoveryPlace, specialResources } from '../src/special.ts';

test('recognizes someone ready to stop using drugs or alcohol, in English and Spanish', () => {
  for (const t of ['I am ready to quit using drugs', "I'm ready to quit using.", 'I want to stop drinking', 'I need to get off fentanyl',
    'how do I get into rehab', 'is there a detox near me', 'I want to get sober', "I'm an addict and I need help", 'where are NA meetings',
    'I need suboxone', 'I want to quit meth', 'quiero dejar las drogas', 'necesito un centro de rehabilitación', 'quiero dejar de tomar'])
    assert.ok(aboutRecovery(t), t);
});

test('does not mistake ordinary words for recovery', () => {
  for (const t of ['I need to stop using my phone so much', 'I need to get clean, where can I shower', 'my food stamps stopped',
    'I am ready to quit my job', 'I need a ride to physical therapy', 'quiero dejar mi trabajo'])
    assert.ok(!aboutRecovery(t), t);
});

test('recovery places are detox, treatment, recovery, and harm reduction', () => {
  assert.ok(isRecoveryPlace({ name: 'Recovery Place: Seattle', details: 'MEDICAL DETOX' }));
  assert.ok(isRecoveryPlace({ name: 'Seattle STEP Clinic', details: 'Low Barrier Harm Reduction Clinic' }));
  assert.ok(!isRecoveryPlace({ name: 'Smile Dental', details: 'Cleanings and fillings' }));
});

test('the youth line is hand-checked', () => {
  const help = specialResources(['youth'], 'WA');
  assert.ok(help.some(r => r.phone === '1-800-786-2929' && r.source && r.verified));
});

test('recovery help is hand-checked and works anywhere', () => {
  const help = specialResources(['recovery'], 'WA');
  assert.ok(help.some(r => r.phone === '1-800-662-4357' && /English and Spanish/.test(r.what)));
  assert.ok(help.every(r => r.area === 'US' && r.source && r.verified));
});
import { nameSim, findDuplicates } from '../src/matching.ts';

test('recognizes immigration enforcement in English and Spanish', () => {
  for (const t of ['ICE took my husband', 'ice agents came to our door', 'my neighbor got deported', 'La migra se llevó a mi hermano', 'I need an immigration lawyer'])
    assert.ok(aboutImmigration(t), t);
});

test('does not mistake ordinary words for immigration', () => {
  for (const t of ['is there ice cream at the food bank', 'icy roads tonight', 'can I pay with my Visa card'])
    assert.ok(!aboutImmigration(t), t);
});

test('pets and state resources', () => {
  assert.ok(aboutPets('her dog is alone'));
  const wa = specialResources(['immigration'], 'WA');
  assert.equal(wa[0].area, 'WA');                          // state help first
  assert.ok(wa.every(r => r.area === 'US' || r.area === 'WA'));
  assert.ok(wa.every(r => r.source && r.verified));        // every entry says where it came from
  assert.ok(!specialResources(['immigration'], 'TX').some(r => r.category === 'pets'));
});

test('duplicate matching ignores shared common words', () => {
  assert.ok(nameSim('Winslow Public Library', 'Community Library') < 0.9);
  assert.equal(findDuplicates({ name: 'Mary Place', zip: '98104' }, [{ name: "Mary's Place", zip: '98104' }]).length, 1);
});
