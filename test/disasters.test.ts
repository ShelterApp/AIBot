// Emergency shelters from FEMA's Open Shelters feed: only open ones, pet-friendly first
// when the person has pets, and never a pet promise FEMA didn't make.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toShelters, DISASTER_HELP, localWeather, femaAlerts } from '../src/disasters.ts';

// The real Washington alerts on December 9, 2026, when Manda asked for food in Seattle and got
// a Mason County flood, mountain snow, and the same FEMA wildfire notice three times.
const nws = (event: string, areaDesc: string, ugc: string[]) => ({ properties: { event, areaDesc, severity: 'Severe', geocode: { UGC: ugc } } });
const washington = [
  nws('Flood Warning', 'Mason, WA', ['WAC045']),
  nws('Winter Storm Warning', 'Cascades of Pierce and Lewis Counties', ['WAZ304']),
  nws('Winter Storm Warning', 'Cascades of Whatcom and Skagit Counties; Cascades of Snohomish and Northern King Counties', ['WAZ301', 'WAZ302']),
];
const SEATTLE = ['WAZ315', 'WAC033', 'WAZ654'];
const SHELTON = ['WAZ317', 'WAC045', 'WAZ654'];

test('weather warnings show only for the person\'s own area', () => {
  assert.deepEqual(localWeather(washington, SEATTLE), []);
  assert.deepEqual(localWeather(washington, SHELTON).map(a => a.title), ['Flood Warning']);
});

test('a warning for the same county\'s mountains is not a warning for its city', () => {
  // King County's mountains (WAZ302) are in King County, but not in Seattle's zones.
  assert.equal(localWeather(washington, ['WAZ302', 'WAC033']).length, 1);
  assert.equal(localWeather(washington, SEATTLE).length, 0);
});

const DEC9 = Date.parse('2026-12-09T12:00:00Z');
const fema = (n: number, area: string, end: string | null) => ({ disasterNumber: n, declarationTitle: 'WILDFIRES', incidentType: 'Fire',
  declarationDate: '2026-12-01T00:00:00Z', designatedArea: area, incidentBeginDate: '2026-07-23T00:00:00Z', incidentEndDate: end });
const lastSummer = [fema(4959, 'Okanogan (County)', '2026-08-25T00:00:00Z'), fema(4959, 'Yakima (County)', '2026-08-25T00:00:00Z'),
  fema(4961, 'Yakama Reservation', '2026-08-03T00:00:00Z'), fema(4962, 'Colville Indian Reservation', '2026-08-25T00:00:00Z')];

test('FEMA notices for fires that ended months ago are not alerts', () => {
  assert.deepEqual(femaAlerts(lastSummer, 'King County', DEC9), []);
  assert.deepEqual(femaAlerts(lastSummer, 'Okanogan County', DEC9), []);
});

test('a FEMA disaster still going on in their county is an alert, once', () => {
  const now = [fema(5001, 'King (County)', null), fema(5001, 'King (County)', null), fema(5002, 'Pierce (County)', null)];
  assert.deepEqual(femaAlerts(now, 'King County', DEC9).map(a => a.url), ['https://www.fema.gov/disaster/5001']);
  assert.equal(femaAlerts([fema(5003, 'Statewide', null)], 'King County', DEC9).length, 1);
  assert.equal(femaAlerts([fema(5004, 'King (County)', '2026-12-01T00:00:00Z')], 'King County', DEC9).length, 1, 'ended a week ago still counts');
  assert.equal(femaAlerts([fema(5005, 'King (County)', null)], undefined, DEC9).length, 0, 'no county known, no county alerts');
});

const rec = (name: string, status: string, pets: string | null) => ({ attributes: {
  shelter_name: name, address: '201 E Gregory St', city: 'Pensacola', state: 'FL', zip: '32502',
  shelter_status: status, pet_accommodations_code: pets } });

test('only open shelters are shown', () => {
  const list = toShelters([rec('Bay Center', 'OPEN', null), rec('Old School', 'CLOSED', null)]);
  assert.deepEqual(list.map(r => r.name), ['Bay Center']);
  assert.match(list[0].what, /201 E Gregory St, Pensacola, FL 32502/);
});

test('pet-friendly shelters come first when the person has pets', () => {
  const list = toShelters([rec('No Pets Hall', 'OPEN', 'NONE'), rec('Pet Center', 'OPEN', 'PETS_OK')], true);
  assert.equal(list[0].name, 'Pet Center');
  assert.match(list[0].what, /Accepts pets/);
  assert.doesNotMatch(list[1].what, /Accepts pets/);
});

test('the Red Cross map is always there as a fallback', () => {
  assert.ok(DISASTER_HELP.some(r => r.url?.includes('redcross.org')));
});

test('shelter cards point to the Red Cross map to confirm', () => {
  assert.match(toShelters([rec('Bay Center', 'OPEN', null)])[0].what, /check the Red Cross map/);
});
