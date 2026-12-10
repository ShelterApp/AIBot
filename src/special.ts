// Hand-checked resources for situations listings don't cover well, such as people
// targeted or detained by immigration enforcement, and their pets. Each entry records
// its source and the date it was verified; re-check them often, since hotlines change.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export interface SpecialResource {
  category: 'immigration' | 'pets' | 'disaster' | 'recovery' | 'youth';
  area: string;          // "US" or a two-letter state
  name: string;
  what: string;
  phone?: string;
  email?: string;
  url?: string;
  source: string;
  verified: string;
}

const PATH = join(import.meta.dirname, '..', 'data', 'special-resources.json');   // found from here, wherever the server starts
const all: SpecialResource[] = existsSync(PATH) ? JSON.parse(readFileSync(PATH, 'utf8')) : [];

// State resources first (they're closest), then national ones.
export function specialResources(categories: string[], state?: string): SpecialResource[] {
  const pick = all.filter(r => categories.includes(r.category) && (r.area === 'US' || r.area === state));
  return pick.sort((a, b) => Number(b.area === state) - Number(a.area === state));
}

// Recognizes immigration enforcement, carefully: "ICE" only in capitals or with agent words,
// so "ice cream" or "icy roads" don't count.
const IMMIGRATION = /\bICE\b|\bice (agents?|officers?|raids?|took|came|detained|arrested)|\b(by|from) ice\b|la migra|immigration (agents?|officers?|raids?|detention|court|lawyer|help)|deport\w*|detenid\w*|deportad\w*|inmigraci\w*|undocumented|asylum|green card/;

export function aboutImmigration(text: string): boolean {
  return IMMIGRATION.test(text) || /\bimmigra\w*|deport\w*|la migra/i.test(text);
}

// Ready to stop using drugs or alcohol, or looking for detox, treatment, or recovery.
// "Stop using" needs a drug, or nothing after it, so "stop using my phone" doesn't count.
// "Get clean" alone often means a shower, so it doesn't count either.
const DRUG = '(?:drugs|dope|meth|heroin|fentanyl|fetty|opioids?|opiates?|pills|crack|cocaine|coke|alcohol|booze|benzos?|xanax|oxy\\w*|percs?|speed)';
const RECOVERY = new RegExp([
  `\\b(?:quit|quitting|stop|stopping|give up|giving up|get off|getting off|kick|kicking|come off|coming off|done with|cut back on|cut down on)\\s+(?:(?:using|doing|taking|shooting|smoking)\\s+)?${DRUG}\\b`,
  `\\b(?:quit|quitting|stop|stopping)\\s+(?:using|drinking)(?=\\s*(?:$|[.,!?]|now\\b|today\\b|for good\\b|and\\b))`,
  `\\b(?:get|getting|stay|staying)\\s+sober\\b`, `\\bclean and sober\\b`, `\\bclean (?:from|off) ${DRUG}`,
  `\\b(?:detox|rehab|sober living|methadone|suboxone|buprenorphine|narcotics anonymous|alcoholics anonymous|(?:aa|na) meetings?)\\b`,
  `\\b(?:recovery|treatment) (?:program|house|home|center|centre|bed)s?\\b`, `\\b(?:drug|alcohol|addiction|substance(?: use| abuse)?) (?:treatment|help|program|counseling|services)\\b`,
  `\\b(?:i'?m|i am)(?: an?)? (?:addict|alcoholic)\\b`, `\\baddicted to\\b`,
  `\\bdejar (?:las drogas|el alcohol|de (?:usar|tomar|beber|consumir|drogarme))\\b`, `\\b(?:desintoxicaci[oó]n|rehabilitaci[oó]n)\\b`, `\\bsoy (?:adict[oa]|alcoh[oó]lic[oa])\\b`,
].join('|'), 'i');

export function aboutRecovery(text: string): boolean {
  return RECOVERY.test(text.replace(/[’‘]/g, "'"));
}

const RECOVERY_PLACE = /detox|substance|addiction|recovery|sober|rehab|opioid|methadone|suboxone|buprenorphine|chemical dependency|withdrawal|harm reduction/i;
export const isRecoveryPlace = (l: { name: string; details: string }) => RECOVERY_PLACE.test(`${l.name} ${l.details}`);

export function aboutPets(text: string): boolean {
  return /\b(pets?|dogs?|cats?|puppy|kitten|perro|gato|mascota)\b/i.test(text);
}
