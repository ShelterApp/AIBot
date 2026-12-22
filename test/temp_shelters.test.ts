import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchListings, localDay, type Listing } from '../src/listings.ts';

const base: Listing = { name: 'A', address: '1 Main St', city: 'Seattle', state: 'WA', zip: '98104', phone: '', tel: '', website: '', types: ['SHELTER'], who: ['ALL'], details: '', hours: '' } as Listing;

test('a temporary shelter is left out after its last open day (Dec 21 2026 bug check)', () => {
  const all = [{ ...base, name: 'Closed', openUntil: '2000-01-01' }, { ...base, name: 'Open', openUntil: '2999-01-01' }, { ...base, name: 'Regular' }];
  const names = searchListings(all, { type: 'SHELTER', city: 'Seattle', state: 'WA' } as any, 10).map(l => l.name);
  assert.ok(!names.includes('Closed'));
  assert.ok(names.includes('Open') && names.includes('Regular'));
});

test('localDay gives YYYY-MM-DD in Pacific time', () => {
  assert.equal(localDay(new Date('2026-12-22T07:00:00Z')), '2026-12-21');
});
