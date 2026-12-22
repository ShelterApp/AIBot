// ShelterApp listings: load them and search them. All facts shown to a person
// come from here, never from the AI model.
import { readFileSync, existsSync } from 'node:fs';

export interface Listing {
  name: string;
  openUntil?: string;   // last open day (YYYY-MM-DD) of a temporary listing, e.g. a severe weather shelter
  address: string;
  city: string;
  state: string;
  zip: string;
  phone: string;
  tel: string;          // the number to dial, or '' when it can't connect
  website: string;
  types: string[];      // FOOD, SHELTER, HEALTH, RESOURCES, WORK
  who: string[];        // MEN, WOMEN, KIDS, SENIORS, DISABLED, FAMILIES, LGBT, ALL
  details: string;
  hours: string;
  lat?: number;         // the listing's map point, when the export has one
  lon?: number;
}

export interface SearchQuery {
  lat?: number;         // the spot they named (a neighborhood, a corner) or their device: nearest first
  lon?: number;
  type?: string;        // food | shelter | health | resources | work
  zip?: string;
  city?: string;
  state?: string;
  who?: string;         // men | women | kids | seniors | disabled | families | lgbt
  keywords?: string;    // e.g. "pets", "showers"
  night?: boolean;      // evening or night: show places open 24/7 first
}

// "MONDAY08:00 AM - 05:00 PM; TUESDAY08:00 AM - 05:00 PM" -> "Mon-Tue 8:00 AM - 5:00 PM"
export function tidyHours(s: string): string {
  const parts = s.split(';').map(p => p.trim()).filter(Boolean);
  const days = parts.map(p => p.match(/^(MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY)\s*(.*)$/i));
  if (!parts.length || days.some(d => !d)) return s.trim();
  const fmt = (t: string) => t.replace(/\b0(\d):/g, '$1:');
  const groups: { from: string; to: string; time: string }[] = [];
  for (const d of days as RegExpMatchArray[]) {
    const day = d[1][0] + d[1].slice(1, 3).toLowerCase(), time = fmt(d[2]);
    const g = groups.at(-1);
    if (g && g.time === time) g.to = day; else groups.push({ from: day, to: day, time });
  }
  return groups.map(g => `${g.from === g.to ? g.from : `${g.from}-${g.to}`} ${g.time}`).join('; ');
}

// Only real web links: "www.x.org" gets https://, and anything like "javascript:" is dropped.
// The site name needs a dot, so a typo like "https://countylibrary/" is no link at all.
export function safeUrl(s: string): string {
  const t = s.trim();
  if (/^https?:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#]\S*)?$/i.test(t)) return t;
  if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(t)) return 'https://' + t;
  return '';
}

// What a Call link dials. Only the first of two numbers; an extension is dialed after a
// pause; and a number missing digits gets no link, since it could only reach a stranger.
export function telLink(phone: string): string {
  const first = phone.split(/[;/,]|\bor\b/i)[0];
  const [main, ext] = first.split(/\s*(?:ext\.?|extension|x|#)\s*(?=\d)/i);
  const d = main.replace(/\D/g, '');
  const number = d.length === 10 ? '1' + d : d.length === 11 && d[0] === '1' ? d : '';
  if (!number) return '';
  const extDigits = (ext ?? '').replace(/\D/g, '');
  return `tel:+${number}${extDigits ? ',' + extDigits : ''}`;
}

const split = (s: unknown) => String(s ?? '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean);

// Older audit exports split "Street, Suite 100, City, ST, ZIP" from the front, so a suite
// became the city (and the state was lost) and a street number could become the ZIP.
// Reading the full address from the end fixes both; other shapes keep the saved fields.
export function fromAddress(full: string): { address1: string; city: string; state: string; zip: string } | null {
  const m = full.trim().match(/^(.+),\s*([^,]+),\s*([A-Za-z]{2})(?:,\s*|\s+)(\d{5})(?:-\d{4})?$/);
  return m ? { address1: m[1].trim(), city: m[2].trim(), state: m[3].toUpperCase(), zip: m[4] } : null;
}

// The street line only: no "." placeholders, no web links, and no repeat of the city.
export function streetOnly(address: string, city: string): string {
  if (!/[a-z0-9]/i.test(address) || /^(https?:|www\.)/i.test(address.trim())) return '';
  const at = city ? address.toLowerCase().indexOf(`, ${city.toLowerCase()}`) : -1;
  return at > 0 ? address.slice(0, at) : address;
}

// Reads either an audit-tool inventory export (real listings) or the small demo file.
// Only approved listings are used, and staff fields like `added_by` are dropped.
export function loadListings(path: string): Listing[] {
  if (!existsSync(path)) return [];
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>[];
  return raw
    .filter(r => !r.approval || r.approval === 'Approved')
    .map(r => ({ ...r, ...fromAddress(String(r.address_full ?? '')) }))
    .map(r => ({
      name: String(r.name ?? ''),
      address: streetOnly(String(r.address1 ?? ''), String(r.city ?? '')),
      city: String(r.city ?? ''),
      state: String(r.state ?? '').toUpperCase(),
      zip: String(r.zip ?? '').slice(0, 5),
      phone: /[1-9]/.test(String(r.phone ?? '')) ? String(r.phone) : '',               // drop (000) 000-0000
      tel: /[1-9]/.test(String(r.phone ?? '')) ? telLink(String(r.phone)) : '',
      website: safeUrl(String(r.website ?? '')),
      types: split(r.services ?? (r.type as string[] | undefined)?.join(',')),
      who: split(r.categories ?? (r.category as string[] | undefined)?.join(',')),
      details: String(r.service_details ?? r.serviceSummary ?? ''),
      hours: tidyHours(String(r.schedule ?? '')) || 'Call for hours',
      ...point(r.lat, r.lon),
      ...(/^\d{4}-\d{2}-\d{2}$/.test(String(r.open_until ?? '')) ? { openUntil: String(r.open_until) } : {}),
    }))
    .filter(l => l.name && l.state);
}

// A map point only when both numbers are real (0,0 is a blank, not a place).
function point(lat: unknown, lon: unknown): { lat?: number; lon?: number } {
  const a = Number(lat), o = Number(lon);
  return lat != null && lon != null && Number.isFinite(a) && Number.isFinite(o) && (a !== 0 || o !== 0) ? { lat: a, lon: o } : {};
}

// Today's date where the listings are (Pacific time), as YYYY-MM-DD.
export function localDay(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

// Straight-line miles between two map points.
export function milesBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

// Ranks listings: same zip first, then same area (first 3 zip digits), then same city.
// When we know the spot they named, places nearer to it come first within each step, so
// "Beacon Hill" doesn't get Capitol Hill ahead of places next door (tester report, Dec 20 2026).
// Returns nothing rather than far-away results, so no one is sent across the state.
export function searchListings(all: Listing[], q: SearchQuery, limit = 5): Listing[] {
  const type = q.type?.toUpperCase();
  const who = q.who?.toUpperCase();
  const city = q.city?.trim().toLowerCase();
  const state = q.state?.trim().toUpperCase();
  const words = (q.keywords ?? '').toLowerCase().split(/\W+/).filter(w => w.length > 2);

  const scored: { l: Listing; score: number }[] = [];
  const today = localDay();
  for (const l of all) {
    if (l.openUntil && l.openUntil < today) continue;   // a temporary shelter that has closed (Dec 21 2026 bug check)
    if (type && !l.types.includes(type)) continue;
    if (who && !(l.who.includes(who) || l.who.includes('ALL'))) continue;
    if (state && l.state !== state) continue;

    let score = 0;
    if (q.zip && l.zip === q.zip) score = 3;
    else if (q.zip && l.zip.slice(0, 3) === q.zip.slice(0, 3)) score = 2;
    else if (city && l.city.toLowerCase() === city) score = 2;
    if (score === 0) continue;

    const text = `${l.name} ${l.details}`.toLowerCase();
    score += words.filter(w => text.includes(w)).length * 0.5;
    // At night a place open 24/7 nearby beats a daytime-only place a few blocks closer.
    // Some listings write 24/7 as "Mon-Sun 12:00 AM - 11:59 PM".
    // During a severe weather activation, the open temporary shelters come first (Dec 21 2026).
    if (type === 'SHELTER' && l.openUntil) score += 2;
    if (q.night && /24\s*\/\s*7|24 hours|Mon-Sun 12:00 AM - 11:59 PM/i.test(l.hours)) score += 1.5;
    scored.push({ l, score });
  }
  const here = q.lat != null && q.lon != null ? { lat: q.lat, lon: q.lon } : undefined;
  const far = (l: Listing) => here && l.lat != null && l.lon != null ? milesBetween(here, { lat: l.lat, lon: l.lon }) : Infinity;
  return scored.map(s => ({ ...s, miles: far(s.l) }))
    .sort((a, b) => b.score - a.score || a.miles - b.miles).slice(0, limit).map(s => s.l);
}
