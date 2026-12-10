// Disaster mode: official alerts for the person's area, from free public feeds
// (FEMA and the National Weather Service). No key, no sign-up. Only the state and the center of
// their city (rounded to about 1 km) are sent, never anything about the person.
// Alerts are only for their own area: on December 9, 2026, a food search in Seattle showed a
// Mason County flood, mountain snow, and a FEMA notice for fires that ended in August.

import type { SpecialResource } from './special.ts';
import type { Spot } from './geo.ts';

export interface Alert { title: string; detail: string; source: string; url: string }

const cache = new Map<string, { at: number; alerts: Alert[] }>();
const TEN_MIN = 10 * 60 * 1000;

async function getJson(url: string): Promise<any> {
  const r = await fetch(url, {
    headers: { 'User-Agent': 'ShelterApp-AIBot (github.com/ShelterApp/AIBot)', Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// FEMA often declares a disaster weeks or months after it, so recovery money can flow. Only a
// disaster still going on, or that ended in the last two weeks, in their county (or the whole
// state) is an alert. A county name like "King County" matches FEMA's "King (County)".
const countyName = (s?: string) => String(s ?? '').toLowerCase()
  .replace(/\s*\([^)]*\)\s*$/, '').replace(/\s+(?:county|parish|borough|census area|municipality)$/, '').trim();

export function femaAlerts(rows: any[], county?: string, now = Date.now()): Alert[] {
  const mine = countyName(county);
  const seen = new Set<number>();
  return rows.filter(r => {
    const end = r.incidentEndDate ? Date.parse(r.incidentEndDate) : NaN;
    const current = !r.incidentEndDate || (Number.isFinite(end) && now - end < 14 * 86400000);
    const here = /^statewide$/i.test(String(r.designatedArea ?? '')) || (mine !== '' && countyName(r.designatedArea) === mine);
    return current && here && !seen.has(r.disasterNumber) && seen.add(r.disasterNumber);
  }).slice(0, 3).map(r => ({
    title: `FEMA disaster declared: ${r.declarationTitle}`,
    detail: `${r.incidentType}, declared ${String(r.declarationDate).slice(0, 10)}`,
    source: 'FEMA',
    url: `https://www.fema.gov/disaster/${r.disasterNumber}`,
  }));
}

async function femaRows(state: string): Promise<any[]> {
  const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const url = 'https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries?' + new URLSearchParams({
    $filter: `state eq '${state}' and declarationDate ge '${since}'`,
    $select: 'disasterNumber,declarationTitle,incidentType,declarationDate,designatedArea,incidentEndDate',
    $orderby: 'declarationDate desc',
    $top: '1000',
  });
  return (await getJson(url)).DisasterDeclarationsSummaries ?? [];
}

// Weather warnings name the zones they cover. A spot has three: its forecast zone, its county,
// and its fire weather zone. So a flood warning for the county reaches people camped by the
// river, and snow in the county's mountains doesn't reach the city.
export function localWeather(features: any[], zones: string[]): Alert[] {
  const seen = new Set<string>();
  return features.map(f => f.properties ?? {})
    .filter(p => /^(?:extreme|severe)$/i.test(String(p.severity ?? '')) && p.event
      && (p.geocode?.UGC ?? []).some((z: string) => zones.includes(z)) && !seen.has(p.event) && seen.add(p.event))
    .slice(0, 3)
    .map(p => ({
      title: p.event,
      detail: String(p.areaDesc ?? '').split(';').slice(0, 4).join(';'),
      source: 'National Weather Service',
      url: 'https://www.weather.gov/',
    }));
}

const zoneCache = new Map<string, string[]>();
async function zonesAt(spot: Spot): Promise<string[]> {
  const key = `${spot.lat},${spot.lon}`;
  const hit = zoneCache.get(key);
  if (hit) return hit;
  const p = (await getJson(`https://api.weather.gov/points/${key}`)).properties ?? {};
  const zones = [p.forecastZone, p.county, p.fireWeatherZone].map(u => String(u ?? '').split('/').pop() ?? '').filter(Boolean);
  if (zones.length) zoneCache.set(key, zones);
  return zones;
}

const stateWeather = async (state: string) =>
  (await getJson(`https://api.weather.gov/alerts/active?area=${state}&severity=Extreme,Severe`)).features ?? [];

// ------------------------------------------------------------- emergency shelters
// FEMA's Open Shelters feed (Red Cross and partners report into it). Free, no key, and it
// says which shelters take pets. Counties often report late, so when it's empty we say so
// and give the Red Cross shelter finder, which often has them first.

const SHELTERS_URL = 'https://gis.fema.gov/arcgis/rest/services/NSS/OpenShelters/FeatureServer/0/query';
const shelterCache = new Map<string, { at: number; list: SpecialResource[] }>();

export const DISASTER_HELP: SpecialResource[] = [
  { category: 'disaster', area: 'US', name: 'Red Cross: find an open shelter',
    what: 'Map of emergency shelters open right now. Many counties list shelters here before anywhere else.',
    url: 'https://www.redcross.org/get-help/disaster-relief-and-recovery-services/find-an-open-shelter.html',
    source: 'redcross.org', verified: '2026-10-08' },
  { category: 'disaster', area: 'US', name: 'Disaster Distress Helpline',
    what: 'Free, 24/7 support by call or text after a disaster, in many languages.',
    phone: '1-800-985-5990', source: 'SAMHSA', verified: '2026-10-08' },
];

// Turns FEMA records into cards. Pet-friendly shelters go first when the person has pets.
export function toShelters(features: any[], petsFirst = false): SpecialResource[] {
  const list = features.map(f => f.attributes ?? f)
    .filter(a => String(a.shelter_status ?? '').toUpperCase() === 'OPEN' && a.shelter_name)
    .map(a => {
      const pets = Boolean(a.pet_accommodations_code) && !/^(no|none|n)$/i.test(String(a.pet_accommodations_code));
      const place = [a.address, a.city, [a.state, a.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      return {
        category: 'disaster' as const, area: String(a.state ?? ''),
        name: String(a.shelter_name).replace(/\b\w/g, (c: string) => c.toUpperCase()),
        what: `Emergency shelter, open now. ${place}.${pets ? ' Accepts pets: bring a carrier, leash, food, and vaccine records.' : ''} Please check the Red Cross map to confirm before you go.`,
        source: 'FEMA Open Shelters', verified: 'live', pets,
      };
    });
  if (petsFirst) list.sort((x, y) => Number(y.pets) - Number(x.pets));
  return list.map(({ pets, ...r }) => r);
}

export async function openShelters(state?: string, petsFirst = false): Promise<SpecialResource[]> {
  if (!state || !/^[A-Z]{2}$/.test(state)) return [];
  const hit = shelterCache.get(state);
  let list = hit && Date.now() - hit.at < TEN_MIN ? hit.list : null;
  if (!list) {
    try {
      const data = await getJson(SHELTERS_URL + '?' + new URLSearchParams({
        where: `state='${state}' AND shelter_status='OPEN'`, outFields: '*', f: 'json', resultRecordCount: '50' }));
      list = toShelters(data.features ?? []);
      shelterCache.set(state, { at: Date.now(), list });
    } catch { list = []; }   // the fallback help still shows
  }
  if (!petsFirst) return list.slice(0, 6);
  return [...list].sort((x, y) => Number(/Accepts pets/.test(y.what)) - Number(/Accepts pets/.test(x.what))).slice(0, 6);
}

// Alerts for the center of their city. If it can't be placed on a map, none: an alert for
// somewhere else in the state is noise, and a frightening one at that.
export async function alertsFor(state?: string, spot?: Spot | null): Promise<Alert[]> {
  if (!state || !/^[A-Z]{2}$/.test(state) || !spot) return [];
  const key = `${state}:${spot.lat},${spot.lon}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TEN_MIN) return hit.alerts;
  const results = await Promise.allSettled([
    Promise.all([stateWeather(state), zonesAt(spot)]).then(([features, zones]) => localWeather(features, zones)),
    femaRows(state).then(rows => femaAlerts(rows, spot.county)),
  ]);
  const alerts = results.flatMap(r => (r.status === 'fulfilled' ? r.value : []));
  cache.set(key, { at: Date.now(), alerts });
  return alerts;
}
