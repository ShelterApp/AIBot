// Something specific, like a shower, laundry, an ID, or a dentist. Ikoi shows only places whose
// listing says they offer it, and says plainly when none nearby do. Before this (December 9,
// 2026), "laundry in Seattle" listed a money-help office and four clinics, as "showers and other help".
//
// ask:   how people say it (English and Spanish), matched on what they just wrote.
// place: words a listing uses for it. No place means the usual search for that type.
// label: fits "places for ___" and "I don't see places for ___ listed near there".
//
// Careful with everyday words: "the corner store" is a place, not storage; "free of charge",
// "student", "welfare", and "toothbrush" are not charging, dental care, or bus fare.

export interface Specific { key: string; type: 'resources' | 'health' | 'food'; label: string; ask: RegExp; place?: RegExp }

export const SPECIFIC: Specific[] = [
  { key: 'shower', type: 'resources', label: 'showers', ask: /\bshowers?\b|\bbathe\b|\bwash up\b|\bduchas?\b|\bba[nñ]arme\b/i, place: /shower|ducha/i },
  { key: 'laundry', type: 'resources', label: 'laundry', ask: /\blaundry\b|\blaundromat\b|\bwash (?:my )?clothes\b|\blavander[ií]a\b|\blavar (?:mi )?ropa\b/i, place: /laundry|laundromat|lavander/i },
  // Charging comes before a free phone, so "a phone charger" is charging.
  { key: 'charging', type: 'resources', label: 'phone charging', ask: /\bcharg(?:e|ing) (?:my |a |the )?(?:phone|cell|device|laptop|battery)\b|\b(?:phone )?charger\b|\bcharging (?:station|spot)s?\b|\bcargar (?:mi )?(?:tel[eé]fono|celular)\b|\bcargador\b/i, place: /charging|charger/i },
  { key: 'phone', type: 'resources', label: 'free phones', ask: /\b(?:need|want|get|have no|don'?t have|lost my|lost a) (?:a |my )?(?:free |cheap |new )?(?:cell ?)?phone\b|\bfree (?:cell ?)?phones?\b|\blifeline (?:phone|program)\b|\bobama ?phone\b|\b(?:tel[eé]fono|celular) gratis\b/i, place: /free (?:cell ?)?phones?|lifeline (?:phone|program|service)|cell ?phones?/i },
  { key: 'mail', type: 'resources', label: 'mail service', ask: /\bmail(?:ing)? address\b|\b(?:get|receive|pick up) (?:my )?mail\b|\bp\.?o\.? box\b|\bcorreo\b/i, place: /\bmail\b|mailing address/i },
  { key: 'id', type: 'resources', label: 'help getting an ID', ask: /\b(?:my|an|new|replace|replacement|lost|stolen|state|photo) (?:state |photo )?(?:id|i\.d\.)(?! like)\b|\bid card\b|\bidentification\b|\bbirth certificate\b|\bsocial security card\b|\bdriver'?s licen[cs]e\b|\bidentificaci[oó]n\b/i, place: /\bids?\b|identification|birth certificate|vital records|social security card|vital document/i },
  { key: 'restroom', type: 'resources', label: 'restrooms', ask: /\b(?:bathroom|restroom|toilet|ba[nñ]o)s?\b/i, place: /restroom|bathroom|toilet/i },
  { key: 'clothes', type: 'resources', label: 'clothes and blankets', ask: /\b(?:clothes|clothing|coats?|jackets?|blankets?|shoes|socks|boots|sleeping bags?|ropa|cobijas?|chaquetas?)\b/i, place: /cloth|coat|jacket|blanket|shoes|socks|sleeping bag|ropa/i },
  { key: 'storage', type: 'resources', label: 'storing your things', ask: /\bstore (?:my|our|his|her|all my) (?:stuff|things|belongings|bags?)\b|\bstorage\b|\blockers?\b|\b(?:keep|leave) my (?:stuff|things|belongings|bags?)\b/i, place: /storage|locker/i },
  { key: 'transport', type: 'resources', label: 'bus passes and rides', ask: /\bbus (?:pass|ticket|fare)\w*|\btransportation\b|\bride to\b|\bgas money\b|\bpase de autob[uú]s\b|\btransporte\b/i, place: /bus pass|bus ticket|transportation|\btransit\b|\bfares?\b/i },
  // Getting evicted (not "I got evicted"), or rent: help staying housed.
  { key: 'rent', type: 'resources', label: 'help with rent', ask: /\b(?:getting|being|about to be|going to be|gonna be) evicted\b|\beviction\b|\bevicting\b|\brent\b|\bbehind on (?:my )?(?:bills|payments)\b|\brenta\b|\bdesalojo\b/i, place: /\brent|evict|financial assistance|emergency assistance|housing assistance|tenant|legal aid/i },
  { key: 'benefits', type: 'resources', label: 'help signing up for benefits', ask: /\bfood stamps\b|\bsnap\b|\bebt\b|\bmedicaid\b|\bmedi-?cal\b|\bcalfresh\b|\bssi\b|\bssdi\b|\bdisability (?:benefits|check)\b|\bbenefits\b|\bcupones de comida\b|\bestampillas\b/i, place: /benefit|\bsnap\b|food stamps|\bebt\b|medicaid|medi-cal|calfresh|\bssi\b|ssdi/i },
  // Water and thirst: places for food, where water usually is. No narrower search.
  { key: 'water', type: 'food', label: 'water and food', ask: /\bwater\b|\bthirst\w*|\bagua\b|\btengo sed\b/i },
  { key: 'dental', type: 'health', label: 'dental care', ask: /\bdent(?:ist|al)\b|\btooth(?:ache)?\b|\bteeth\b|\bdentista\b|\bmuelas?\b|\bdientes?\b/i, place: /dental|dentist|teeth|oral health/i },
  { key: 'mental', type: 'health', label: 'mental health care', ask: /\bmental health\b|\btherap(?:y|ist)\b|\bcounsel(?:ing|or|ling)\b|\bpsychiatr\w*|\bsalud mental\b/i, place: /mental|behavioral|counsel|psychiatr|therap/i },
];

export const findSpecific = (text: string): Specific | undefined => {
  const t = text.replace(/[’‘]/g, "'");
  return SPECIFIC.find(s => s.ask.test(t));
};

export const specificByKey = (key?: string): Specific | undefined => SPECIFIC.find(s => s.key === key);

export const offers = (s: Specific, l: { name: string; details: string }) => !s.place || s.place.test(`${l.name} ${l.details}`);
