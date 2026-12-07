// The conversation logic, following CONVERSATION-GUIDE.md. The model does three
// narrow jobs: (1) understand what someone typed, (2) check for signs of danger, and
// (3) write a few warm sentences. Listings, phone numbers, hours, alerts and crisis
// lines are filled in by code, so the model can't invent them.
import { chat, type ChatMessage } from './llm.ts';
import { searchListings, type Listing, type SearchQuery } from './listings.ts';
import { alertsFor, openShelters, DISASTER_HELP, type Alert } from './disasters.ts';
import { crisisKind, crisisBox, isSpanishCrisis, safetyMessage, type CrisisKind, type CrisisLine } from './safety.ts';
import { placeToArea, coordsToArea } from './geo.ts';
import { specialResources, aboutImmigration, aboutPets, type SpecialResource } from './special.ts';

// Not personal data: how many times we've asked about location, the kind of help asked
// for ("shelter", "food"), and how many places we've shown, echoed back by the browser
// so the server stays stateless.
export interface ConvoState { locationAsks: number; need?: string; shown?: number }

export interface Context {
  state?: ConvoState;
  hour?: number;                       // the person's local hour, for "open now" ordering
  coords?: { lat: number; lon: number }; // only if they tapped "Use my location"
}

export interface BotReply {
  reply: string;
  results: Listing[];
  alerts: Alert[];
  crisis: CrisisLine[];
  crisisTitle?: string;                // the crisis box heading, when it isn't in English
  resources?: SpecialResource[];      // hand-checked help, e.g. for people targeted by ICE
  note?: string;                       // the dignity note, shown apart from Ikoi's words
  choices?: Choice[];                  // buttons: a link to a person, or a message to send
  state: ConvoState;
}

export interface Choice { label: string; detail?: string; url?: string; send?: string }

const INTENTS = ['need_help', 'venting', 'wants_to_talk', 'abuse', 'off_topic'];

const DIGNITY_NOTE = 'ShelterApp believes in treating all beings with dignity and respect.';

// After someone hints at not wanting to live: people to talk to, or practical help.
const TALK_CHOICES: Choice[] = [
  { label: 'Talk with someone now', detail: 'Call or text 988, or chat online', url: 'https://988lifeline.org/chat/' },
  { label: 'Talk with a peer', detail: 'A warmline, run by people who have been through hard times too', url: 'https://warmline.org/' },
  { label: 'Find shelter, food, or other help', send: 'I need help finding resources' },
];

// The same moment in Spanish. The peer warmline joins once its Spanish help is confirmed.
const TALK_CHOICES_ES: Choice[] = [
  { label: 'Hablar con alguien ahora', detail: 'Marca 988 y presiona 2, o envía la palabra AYUDA al 988', url: 'https://988lifeline.org/interpretation-services/servicios-en-espanol/' },
  { label: 'Buscar refugio, comida u otra ayuda', send: 'Necesito ayuda para encontrar recursos' },
];

const TYPES = ['food', 'shelter', 'health', 'resources', 'work'];
const WHO = ['men', 'women', 'kids', 'seniors', 'disabled', 'families', 'lgbt'];
const FEELINGS = ['upset', 'angry', 'scared', 'hopeless', 'overwhelmed', 'tired'];

const EXTRACT_PROMPT = `You read a conversation with a person who may be experiencing homelessness. Reply with JSON only:
{"type": one of ${JSON.stringify(TYPES)} or null,
 "zip": 5-digit US zip or null, "city": city name or null, "state": 2-letter US state or null,
 "place": a street, cross street, or nearby place they mentioned (like "corner store on MLK" or "5th and Pine"), or null,
 "who": one of ${JSON.stringify(WHO)} or null (only if they say it),
 "keywords": short extra needs like "pets" or "showers", or null,
 "shared_situation": true if they said they are homeless, unhoused, have no place to go, got kicked out or evicted, are sleeping outside or in a car, or don't know what to do; else false,
 "feeling": one of ${JSON.stringify(FEELINGS)} if their LAST message shows it, else null,
 "immigration": true if they or someone they love is being targeted, detained, or deported by ICE or immigration agents, or they need immigration legal help; else false,
 "danger": "suicide" if their LAST message hints at wanting to die, not wanting to live, or hurting themselves (even indirectly, like "might as well be dead" or "what's the point"); "danger" if they may be abused, attacked, threatened, or unsafe; else null,
 "intent": one of ${JSON.stringify(INTENTS)} for their LAST message: "need_help" if they want a service or answered a question about one; "venting" if they are upset or angry about their situation (even with swearing); "wants_to_talk" if they want someone to talk to or keep sharing feelings without asking for a service; "abuse" ONLY if they insult, threaten, harass, or send sexual or hateful messages aimed at the helper; "off_topic" if they ask for things unrelated to finding help (homework, jokes, poems, tricks),
 "language": REQUIRED, the language of the person's LAST message, like "English" or "Spanish"}
Only set "type" when they ask for something: saying they are homeless, by itself, does NOT set a type.
A place to sleep, a bed, or somewhere to stay means "shelter". Eating or meals means "food". Doctor, clinic, meds means "health".
Jobs mean "work". Showers, laundry, phones, ID, mail, clothes mean "resources".
Use the whole conversation: they may give their location in one message and their need in another.
Never guess a location they did not give.`;

const SAFETY_PROMPT = `You check one message sent to a helper for people who may be experiencing homelessness. Decide if the person may be at risk. Reply with JSON only: {"risk": "suicide" or "danger" or "none"}

"suicide": they may want to die or hurt themselves, even if they only hint at it. This includes feeling like a burden, saying others would be better off, having no reason to go on, saying goodbye, giving things away, or mentioning a plan or the means to do it.
"danger": another person may be hurting, threatening, following, trapping, or sexually exploiting them, or they say they do not feel safe, even if they only hint at it.
"none": everything else. Being homeless, evicted, or kicked out is "none". So is needing a place tonight, alone or with family. So is being tired, hungry, cold, sick, sad, or out of medicine. So is having things stolen, being moved along by police, or being angry about how they have been treated.

Any language. If you truly cannot tell between "none" and a risk, choose the risk.`;

// Asked on its own, because the small model often skips "danger" when it is one field
// among many. It leans toward a false alarm, which costs one gentle line and never blocks
// help, over a miss. Tested on made-up messages only: see "Safety" in CONVERSATION-GUIDE.md.
async function safetyCheck(text: string): Promise<CrisisKind> {
  try {
    const raw = await chat([{ role: 'system', content: SAFETY_PROMPT }, { role: 'user', content: text }], { json: true, maxTokens: 30 });
    return (raw.match(/suicide|danger/i)?.[0].toLowerCase() ?? null) as CrisisKind;
  } catch { return null; }
}

const REPLY_PROMPT = `You are Ikoi, ShelterApp's automated helper (not a person) for people who may be experiencing homelessness.
Speak like a kind, steady outreach worker: plain words, short sentences, no jargon.
Rules:
- Do only what "What to say" asks. Do NOT ask any question: the app adds any question after your words.
- Write at most THREE short sentences.
- Never offer to talk, chat, or "figure things out together": you only help find resources.
- Never offer help or say what you or the app can do or find: the app adds that after your words.
- Never say whether places are open, full, or available: you don't know, and the app shows the listings.
- Never repeat their words back like a robot ("You are homeless."). Say it the way a caring person would.
- Never say "I understand exactly how you feel", never pity, never use cheerful filler, never promise things will be okay.
- Never say "calm down" or comment on how someone talks.
- Never write any service name, address, phone number, hours, or other facts: the app shows those below your words.
- Never ask for a name, phone number, ID, or why they are homeless. Never lecture or say "you should".
- Say "shelter", never "facility" or "placement". Never say "the homeless" or "clients".`;

// The small model likes to add its own offer ("I can help you find shelter"), which can
// clash with the app's next step, so only its caring sentences are kept. A caring sentence
// never needs a number, so any digit means it wrote a phone number or other fact.
const OFFER = /\d|\b(?:i|we)(?:'ll| can| could| will)\b|\b(?:let me|let's|options?|opciones|puedo|podemos|posso|hay lugares)\b/i;
const caringOnly = (text: string) => text.split(/(?<=[.!?])\s+/).filter(s => !OFFER.test(s)).join(' ').trim();

function keywordSearch(text: string) {
  const t = text.toLowerCase();
  const map: [RegExp, string][] = [
    // Whole words only: "Seattle" contains "eat", "Bedford" contains "bed".
    [/\b(sleep\w*|beds?|shelters?|housing|stay|tonight)\b/, 'shelter'], [/\b(food|eat\w*|meals?|hungry|thirst\w*|pantry|pantries)\b/, 'food'],
    [/\b(doctors?|clinics?|health|medic\w*|dentist)\b/, 'health'], [HOSPITAL, 'health'], [/\b(jobs?|work\w*)\b/, 'work'],
    [/\b(shower\w*|laundry|clothes|phone|mail|id)\b/, 'resources'],
  ];
  return {
    type: map.find(([re]) => re.test(t))?.[1],
    zip: t.match(/\b\d{5}\b/)?.[0],
    shared_situation: /homeless|unhoused|no place|nowhere|kicked out|evicted|my car|don'?t know what to do/.test(t),
  };
}

function clean(raw: any) {
  const pick = (v: unknown, allowed?: string[]) => {
    const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
    if (!s || s === 'null') return undefined;
    return allowed && !allowed.includes(s) ? undefined : s;
  };
  const state = String(raw?.state ?? '').trim().toUpperCase();
  return {
    type: pick(raw?.type, TYPES),
    zip: String(raw?.zip ?? '').match(/\d{5}/)?.[0],
    city: pick(raw?.city),
    state: /^[A-Z]{2}$/.test(state) ? state : undefined,
    place: pick(raw?.place),
    who: pick(raw?.who, WHO),
    keywords: pick(raw?.keywords),
    shared_situation: raw?.shared_situation === true,
    feeling: pick(raw?.feeling, FEELINGS),
    intent: pick(raw?.intent, INTENTS) ?? pick(raw?.type, INTENTS),   // the model sometimes puts it in "type"
    immigration: raw?.immigration === true,
    danger: pick(raw?.danger, ['suicide', 'danger']) as 'suicide' | 'danger' | undefined,
    language: typeof raw?.language === 'string' ? raw.language : undefined,
    cityCorrected: false,   // set when a misspelled city was matched to a known one
  };
}

// Works out the state from a zip or city. A city name in more than one state
// ("Portland": Oregon or Maine) is returned as `choices`, so Ikoi asks instead of guessing.
function inferState(all: Listing[], q: SearchQuery): { state?: string; choices: string[] } {
  if (q.state) return { state: q.state, choices: [] };
  const counts = new Map<string, number>();
  for (const l of all) {
    const hit = (q.zip && l.zip.slice(0, 3) === q.zip.slice(0, 3)) || (q.city && l.city.toLowerCase() === q.city);
    if (hit) counts.set(l.state, (counts.get(l.state) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  // Ignore a state with only a stray listing or two (often a data-entry mistake).
  const ranked = sorted.filter(([, n]) => n >= Math.max(2, sorted[0][1] * 0.1)).map(([s]) => s);
  if (!q.zip && ranked.length > 1) return { choices: ranked.slice(0, 3) };
  return { state: ranked[0], choices: [] };
}

// City names that appear in the listings, longest first, built once per listing set.
const cityCache = new WeakMap<Listing[], string[]>();
function knownCities(all: Listing[]): string[] {
  let cities = cityCache.get(all);
  if (!cities) {
    cities = [...new Set(all.map(l => l.city.trim().toLowerCase()).filter(c => c.length >= 4))].sort((a, b) => b.length - a.length);
    cityCache.set(all, cities);
  }
  return cities;
}

// Words that come before a place: English, then "en" (Spanish), "em" (Portuguese),
// "sa" (Tagalog), "ở" (Vietnamese), "à" (French).
const PLACE_WORDS = '(?:in|near|at|around|from|en|em|sa|ở|à|cerca de|perto de)';

// "food in Portland" or a reply that is just "tacoma": find a city the listings know.
// Requires a place word before it (or the whole message), so "mobile clinic" doesn't
// become Mobile, Alabama. A close misspelling after a place word ("in seatle") counts too.
function findPlaceInText(all: Listing[], text: string): { city?: string; cityCorrected?: boolean } {
  const t = text.toLowerCase().replace(/[.,!?]/g, ' ').replace(/\s+/g, ' ').trim();
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const c of knownCities(all)) {
    if (!t.includes(c)) continue;
    if (new RegExp(`^${esc(c)}(?: [a-z]{2,})?$|(?:^|\\s)${PLACE_WORDS} ${esc(c)}(?=\\s|$)`).test(t)) return { city: c };
  }
  for (const m of t.matchAll(new RegExp(`(?:^|\\s)${PLACE_WORDS} (\\S+)(?: (\\S+))?`, 'g'))) {
    for (const guess of [m[2] ? `${m[1]} ${m[2]}` : '', m[1]]) {
      const c = guess ? closestCity(all, guess) : undefined;
      if (c) return { city: c, cityCorrected: c !== guess };
    }
  }
  return {};
}

// The known city closest in spelling ("seatle" -> "seattle"), or nothing if none is close.
// Short words are never guessed at, so "in pain" or "in jail" stay what they are.
function closestCity(all: Listing[], typed: string): string | undefined {
  const t = typed.trim().toLowerCase();
  const cities = knownCities(all);
  if (cities.includes(t)) return t;
  if (t.length < 5) return undefined;
  const limit = t.length >= 8 ? 2 : 1;
  let best: string | undefined;
  let bestDistance = limit + 1;
  for (const c of cities) {
    if (c[0] !== t[0] || Math.abs(c.length - t.length) > limit) continue;
    const d = editDistance(c, t);
    if (d < bestDistance) { best = c; bestDistance = d; }
  }
  return best;
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

// The model sometimes writes the city as "Tacoma, WA" or misspells it, which matches
// nothing, so the state moves to its own field and the spelling goes to a known city.
function tidyCity(all: Listing[], q: { city?: string; state?: string; cityCorrected?: boolean }) {
  if (!q.city || knownCities(all).includes(q.city)) return;
  const [first, rest] = q.city.split(',').map(s => s.trim());
  let city = first;
  let state = rest ? stateCode(rest) : undefined;
  const tail = !rest ? city.match(/^(.+) (\S+)$/) : null;   // "tacoma wa", "tacoma washington"
  if (tail && stateCode(tail[2])) { city = tail[1]; state = stateCode(tail[2]); }
  const known = closestCity(all, city);
  if (known) { q.cityCorrected = known !== city; q.city = known; }
  else q.city = city;
  q.state ??= state;
}

const stateCode = (s: string) => {
  const t = s.trim();
  if (/^[a-z]{2}$/i.test(t) && STATE_NAMES[t.toUpperCase()]) return t.toUpperCase();
  return Object.entries(STATE_NAMES).find(([, name]) => name.toLowerCase() === t.toLowerCase())?.[0];
};

function findStateInText(text: string): string | undefined {
  for (const [code, name] of Object.entries(STATE_NAMES)) {
    // "Washington Ave" or "Virginia St" is a street, not a state.
    if (name.length > 2 && new RegExp(`\\b${name}\\b(?! (?:st|street|ave|avenue|blvd|rd|road|way|dr|park|square)\\b)`, 'i').test(text)) return code;
  }
  const code = text.match(/[A-Za-z]+,\s*([A-Z]{2})\b/)?.[1];   // "Portland, OR"
  return code && STATE_NAMES[code] ? code : undefined;
}

const STATE_NAMES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'DC', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana',
  IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts',
  MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota',
  OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

async function translateTo(lang: string, text: string): Promise<string> {
  if (!text || !lang) return text;
  try {
    return await chat([{ role: 'user', content: `Translate into ${lang}. Keep the meaning exactly and keep it simple. Output only the translation.

${text}` }], { maxTokens: 160 }) || text;
  } catch { return text; }   // English rather than nothing
}

// Backstop for abuse aimed at Ikoi, in case the model misses it.
const ABUSE = /\b(?:(?:fuck|screw) (?:you|off)|you(?:'?re| are) (?:so )?(?:stupid|useless|dumb|an idiot|worthless|a bitch)|(?:stupid|dumb|useless) (?:bot|ai|robot|app))\b|^\W*(?:idiot|moron|stupid|dumbass|loser|bitch)\W*$/i;

// "Are you a real person?" gets a plain answer: Ikoi is automated, and real people are a tap away.
const ASKS_IF_HUMAN = /\b(?:are you (?:a |an )?(?:real|human|person|bot|robot|ai|machine|computer)|is this (?:a )?(?:real person|human|bot|robot|machine)|(?:am i|i'?m) (?:talking|chatting|speaking) (?:to|with) (?:a )?(?:real|human|person|bot|robot|machine)|eres (?:una )?(?:persona|humano|humana|robot))/i;

// A young person on their own: an age under 18 said plainly, or words like "runaway".
// "I'm 12 blocks away" is not an age.
const YOUTH = /\b(?:i'?m|i am|im) 1[0-7](?= ?(?:years?|yrs?|yo|y\/o)\b|\s*(?:and\b|,|\.|!|$))|\b1[0-7] ?(?:years? old|yrs? old|y\/o)\b|\b(?:teenager|minor|runaway|underage)\b|\btengo 1[0-7] años/i;

// Backstop for wanting company, not a service.
const WANTS_TO_TALK = /\b(?:(?:need|want|get me|have no|got no) (?:a )?friends?|no friends|someone to talk to|(?:talk|speak) (?:to|with) (?:someone|somebody|you|a person)|lonely)\b/i;

// After a list: those places didn't work out, or they'd like to see more.
const NOT_WORKING = /\b(?:not open|isn'?t open|aren'?t open|closed|shut down|not there|(?:doesn'?t|didn'?t|don'?t|won'?t) work|not working|turned (?:me|us) away|(?:is|are|was|were) full|no answer|(?:nobody|no one) answered|wrong number|too far|none of (?:those|these|them)|not (?:helpful|useful)|no est[aá]n? abiert[oa]s?|cerrad[oa]s?)\b/i;
const MORE = /\b(?:more|another|others?|anything else|different|next|otr[oa]s?|m[aá]s opciones)\b/i;

// ShelterApp lists few hospitals, so medical care goes ahead of detox, counseling, and online help.
const HOSPITAL = /\bhos?t?i?p[ia]?t?[ao]l\w*|\bemergency room\b|\bambulance\b|\b(?:the|an|nearest|closest) er\b/i;   // catches typos like "hostipal"
const medicalFirst = (list: Listing[]) => {
  const fits = list.filter(l => /hospital|medical cent/i.test(l.name)
    || (/hospital|urgent care|primary care|walk-in|clinic/i.test(`${l.name} ${l.details}`) && !/detox|counsel|behavioral|therapy|recovery|online/i.test(`${l.name} ${l.details}`)));
  return fits.length ? fits : list;
};

const NEED_WORDS: Record<string, string> = { shelter: 'shelter', food: 'food', health: 'health care', resources: 'showers and other help', work: 'work' };

export async function respond(all: Listing[], history: ChatMessage[], ctx: Context = {}): Promise<BotReply> {
  const last = history.filter(m => m.role === 'user').at(-1)?.content ?? '';
  const convo = history.slice(-8).map(m => `${m.role === 'user' ? 'Person' : 'Helper'}: ${m.content}`).join('\n');
  const remembered = TYPES.includes(ctx.state?.need ?? '') ? ctx.state?.need : undefined;
  const state: ConvoState = {
    locationAsks: Math.max(0, Math.min(10, Number(ctx.state?.locationAsks) || 0)),
    shown: Math.max(0, Math.min(1000, Number(ctx.state?.shown) || 0)),
    ...(remembered ? { need: remembered } : {}),
  };
  // Nothing typed (only spaces, or a stray tap): ask, without waiting on the AI.
  if (!last.trim()) return { reply: 'Are you looking for shelter, or is there something else you need first, like food?', results: [], alerts: [], crisis: [], state };

  // 1. Understand the message.
  let q: ReturnType<typeof clean>;
  let modelUp = true;
  try {
    q = clean(JSON.parse(await chat([{ role: 'system', content: EXTRACT_PROMPT }, { role: 'user', content: convo }], { json: true })));
  } catch {
    modelUp = false;
    q = { ...clean({}), ...keywordSearch(history.filter(m => m.role === 'user').map(m => m.content).join(' ')) };
  }
  // The small model sometimes misses the obvious, so plain code fills the gaps, newest
  // message first: people may give their location in one message and their need in another.
  q.type ??= keywordSearch(last).type;
  for (const said of history.filter(m => m.role === 'user').map(m => m.content).reverse()) {
    q.state ??= findStateInText(said);
    if (!q.zip && !q.city) Object.assign(q, { zip: keywordSearch(said).zip }, findPlaceInText(all, said));
    if (q.zip || q.city) break;
  }
  tidyCity(all, q);

  // Safety: fixed patterns first, then the model's safety question, then its danger field.
  const kind = crisisKind(last) ?? (modelUp && last ? await safetyCheck(last) : null) ?? q.danger ?? null;
  const lang0 = q.language && !/english/i.test(q.language) ? q.language : '';
  // Crisis words in Spanish are fixed text, never the model's translation.
  const spanish = Boolean(kind) && (/^es\b|spanish|espa[nñ]ol/i.test(lang0) || isSpanishCrisis(last));
  const box = crisisBox(kind, spanish);
  const safety = safetyMessage(kind, spanish);
  const safetyWords = spanish ? safety : await translateTo(lang0, safety);
  const allUser = history.filter(m => m.role === 'user').map(m => m.content).join(' ');
  const immigration = aboutImmigration(last) || (last && q.immigration) || (aboutImmigration(allUser) && !q.type);

  // Human behavior as it is: some messages aren't looking for a service. Safety always
  // comes first, and someone asking for help is never treated as abuse. The model repeats
  // the need from earlier in the conversation, so only a new one counts as asking now.
  const askingNow = Boolean(keywordSearch(last).type)
    || Boolean(q.type && q.type !== remembered && !ABUSE.test(last) && !WANTS_TO_TALK.test(last) && !ASKS_IF_HUMAN.test(last));
  if (!kind && !askingNow && !immigration) {
    const intent = ABUSE.test(last) ? 'abuse' : ASKS_IF_HUMAN.test(last) ? 'asks_if_human' : WANTS_TO_TALK.test(last) ? 'wants_to_talk' : q.intent;
    if (intent === 'asks_if_human') {
      return { reply: await translateTo(lang0, "I'm an automated helper, not a person. There are real people ready to listen right now, or I can help you find resources."),
        choices: TALK_CHOICES, results: [], alerts: [], crisis: [], state };
    }
    if (intent === 'abuse') {
      return { reply: await translateTo(lang0, "I'm here if you need help finding shelter, food, or other resources."),
        note: await translateTo(lang0, DIGNITY_NOTE), results: [], alerts: [], crisis: [], state };
    }
    if (intent === 'off_topic' && !remembered) {
      return { reply: await translateTo(lang0, "I'm only able to help find resources like shelter, food, and health care. What can I help you find?"),
        results: [], alerts: [], crisis: [], state };
    }
    if (intent === 'wants_to_talk' && !q.shared_situation) {
      return { reply: await translateTo(lang0, "I'm an automated helper, so I'm not the best one to talk with. There are real people ready to listen right now, or I can help you find resources."),
        choices: TALK_CHOICES, results: [], alerts: [], crisis: [], state };
    }
  }

  // The model reads the whole conversation, but care belongs to what was just said, so
  // "Main and 10th" doesn't hear "Not having a place to go is really hard" all over again.
  if (history.filter(m => m.role === 'user').length > 1) q.shared_situation = false;
  // Small models miss this sometimes, so code catches the common ways people say it too.
  if (/homeless|unhoused|no ?where to (go|stay|sleep)|no place to (go|stay|sleep)|kicked out|evicted|sleeping (outside|outdoors|in my car|on the street)|lost my (home|house|apartment|place)|don'?t know what to do/i.test(last)) {
    q.shared_situation = true;
  }
  // Someone who only says "I'm homeless" hasn't asked for anything yet: ask, don't assume.
  const asked = history.filter(m => m.role === 'user').map(m => m.content).join(' ');
  if (q.shared_situation && !state.need && (!q.language || /english/i.test(q.language))
      && !/shelter|housing|bed|sleep|stay|food|eat|hungry|thirst|meal|doctor|clinic|hospital|health|shower|laundry|job|work/i.test(asked)) {
    q.type = undefined;
  }
  // What they already asked for still stands, in any language, until they ask for something else.
  q.type ??= state.need;
  // A storm, fire, or flood coming: they need a safe place, so look for emergency shelters.
  const emergency = /evacuat\w*|hurricane|tropical storm|storm surge|flood\w*|wildfire|fire evac|tornado|hurac[aá]n|inundaci\w*|evacuar/i.test(allUser);
  // The model sometimes files an evacuation under "resources", so that only counts if they asked for it.
  if (emergency && (!q.type || (q.type === 'resources' && !keywordSearch(last).type))) q.type = 'shelter';
  if (q.type) state.need = q.type;
  // A young person on their own: youth programs first, and none for adults only.
  if (YOUTH.test(allUser)) { q.who = 'kids'; q.keywords = `youth young teen ${q.keywords ?? ''}`.trim(); }

  // 2. Work out a general area: device location, then zip, then a nearby place, then city.
  if (ctx.coords) {
    const area = await coordsToArea(ctx.coords.lat, ctx.coords.lon);
    if (area) Object.assign(q, { zip: area.zip ?? q.zip, city: area.city ?? q.city, state: area.state ?? q.state });
  } else if (!q.zip && q.place && (q.city || q.state)) {
    // Only look up a place once we know the city, or "a corner store" could match anywhere.
    // It needs the state too: "Main and 10th, Tacoma" alone lands in Tulsa. A city in two
    // states waits for the "which state?" question below.
    const known = inferState(all, q);
    const area = known.choices.length ? null : await placeToArea(q.place, q.city, known.state);
    if (area && (!known.state || area.state === known.state) && (!q.city || area.city === q.city)) {
      Object.assign(q, { zip: area.zip ?? q.zip, city: q.city ?? area.city, state: q.state ?? area.state });
    }
  }
  const where = inferState(all, q);
  if (where.choices.length && q.city) {
    // Same city name in several states: ask which one, rather than send someone to the wrong state.
    const city = q.city.replace(/\b\w/g, c => c.toUpperCase());
    const options = where.choices.map(s => `${city}, ${STATE_NAMES[s] ?? s}`);
    const ask = `Which state is that? For example, ${options.slice(0, -1).join(', ')} or ${options.at(-1)}.`;
    return { reply: [safetyWords, await translateTo(lang0, ask)].filter(Boolean).join(' '), results: [], alerts: [], ...box, state };
  }
  q.state = where.state;
  const hasPlace = Boolean(q.zip || q.city);
  const night = ctx.hour !== undefined && (ctx.hour >= 17 || ctx.hour < 7);

  // People targeted or detained by immigration enforcement, and their pets: hand-checked
  // national and state resources, plus any local ShelterApp listings that help.
  if (immigration) {
    const pets = aboutPets(allUser);
    const resources = specialResources(pets ? ['immigration', 'pets'] : ['immigration'], q.state);
    const localRe = pets ? /immigra|refugee|asylum|legal|pet|animal|veterinar/i : /immigra|refugee|asylum|legal/i;
    const local = hasPlace ? all.filter(l => localRe.test(`${l.name} ${l.details}`)
      && ((q.zip && l.zip.slice(0, 3) === q.zip.slice(0, 3)) || (q.city && l.city.toLowerCase() === q.city))).slice(0, 5) : [];
    const parts = [
      "I'm so sorry. Being targeted, or having someone you love taken, is frightening. Here are organizations that can help. I don't save anything you tell me.",
      pets ? 'If a pet was left behind, local animal shelters or humane societies may be able to help with temporary care.' : '',
      hasPlace ? '' : "If you tell me your city or state, I can show local help too.",
    ].filter(Boolean).join(' ');
    return { reply: [safetyWords, await translateTo(lang0, parts)].filter(Boolean).join(' '), resources, results: local, alerts: [], ...box, state };
  }

  // 3. Search (facts come only from here). A follow-up to the same search never repeats the
  //    list: it shows the next places, or asks what else they need.
  const hospital = HOSPITAL.test(last);
  const said = last.toLowerCase();
  const newPlace = Boolean(ctx.coords) || [q.city, q.zip, q.place].some(p => p && said.includes(p)) || Boolean(findStateInText(last));
  const followUp = hasPlace && Boolean(state.shown) && q.type === remembered && !hospital && !newPlace;
  const wantsMore = followUp && (NOT_WORKING.test(last) || MORE.test(last) || Boolean(keywordSearch(last).type));
  const pool = hasPlace && q.type ? searchListings(all, { ...q, night }, 100) : [];
  const already = followUp ? state.shown ?? 0 : 0;
  const results = followUp && !wantsMore ? [] : (hospital ? medicalFirst(pool) : pool).slice(already, already + 5);
  state.shown = already + results.length;
  const alerts = hasPlace && !followUp ? await alertsFor(q.state) : [];
  // Emergency shelters when there's a disaster: FEMA's live list (pet-friendly first if they
  // have pets), and always the Red Cross map, since counties often report late.
  // Disaster help shows when they named an emergency, or when emergency shelters are open in
  // their state. A weather alert alone shows only the alert, not a disaster message.
  const shelterWatch = hasPlace && !followUp && q.type === 'shelter' && (emergency || alerts.length > 0);
  const emergencyShelters = shelterWatch ? await openShelters(q.state, aboutPets(allUser)) : [];
  const disaster = shelterWatch && (emergency || emergencyShelters.length > 0);
  const disasterResources = disaster ? [...emergencyShelters, ...DISASTER_HELP] : undefined;

  // 4. Decide what to say, following the conversation guide. The model writes only the
  //    empathy line; every fact, next step, question and safety line is fixed text, so
  //    the wording is always the one people with frontline expertise chose.
  const angry = q.feeling === 'angry' || q.intent === 'venting';
  const empathy = kind === 'suicide' ? ''   // the fixed safety message already speaks to them
    : angry
      ? 'Calmly name their frustration without judging it, for example that being turned away again and again is exhausting.'
      : q.shared_situation || q.feeling
        ? 'In your own caring words, acknowledge what they shared, then say that it is really hard. For example: "Thank you for telling me. Not having a place to go is really hard."'
        : '';
  const need = q.type ? NEED_WORDS[q.type] : '';
  let statement = '';
  let question = '';
  let askedLocation = false;
  if (!q.type) {
    question = 'Are you looking for shelter, or is there something else you need first, like food?';
  } else if (!hasPlace && state.locationAsks >= 2) {
    statement = `That's okay. Whenever you can tell me a city, I can look. You can also tap "Use my location". It's never saved.`;
  } else if (!hasPlace) {
    state.locationAsks++;
    askedLocation = true;
    question = state.locationAsks === 1
      ? "What city are you in? If you know a street, a cross street, or a place nearby, like a store or bus stop, that helps too. I don't save it."
      : `Is there a street name or a place you can see nearby, like a store, library, church, or bus stop? You can also tap "Use my location". It's never saved.`;
  } else if (followUp && !wantsMore) {
    question = 'What else can I help you find?';
  } else if (wantsMore) {
    const sorry = NOT_WORKING.test(last) ? "I'm sorry those didn't work out. " : '';
    statement = results.length
      ? `${sorry}Here are some other places for ${need}. Please call ahead, since hours and space can change.`
      : `${sorry}Those are all the ${need} listings I have near there. If you tell me a nearby city, I can look there too.`;
  } else if (results.length) {
    statement = hospital
      ? `I don't have many hospitals listed, so here are places for ${need} near you. Please call ahead, since hours and space can change.`
      : `Here are places for ${need} near you. Please call ahead, since hours and space can change.`;
    if (alerts.length) statement += ' There are also official emergency alerts for your state above.';
    if (!q.zip) question = "If you tell me a street or a place nearby, I can show what's closest.";
  } else if (disaster) {
    statement = `I don't see a regular shelter listing near there.`;
  } else {
    statement = `I couldn't find ${need} listings near there yet. If you tell me a nearby city, I can look there too.`;
  }
  if (disaster) {
    statement += emergencyShelters.length
      ? (aboutPets(allUser) && emergencyShelters.some(r => /Accepts pets/.test(r.what))
        ? ' Emergency shelters are open in your state. The ones that take pets are listed first.'
        : ' Emergency shelters are open in your state, listed below.')
      : " I don't see emergency shelters posted for your state yet. Counties often post them late, so the Red Cross map below will have the newest list.";
    statement = statement.trim();
  }
  // A corrected spelling is said out loud, so a wrong guess is easy to catch.
  if (q.cityCorrected && hasPlace && statement && q.city) statement = `I looked in ${q.city.replace(/\b\w/g, c => c.toUpperCase())}. ${statement}`;
  let choices: Choice[] | undefined;
  if (kind === 'suicide') {
    question = 'Would you like to talk with someone, or would you like help finding shelter, food, or something else? Either is okay.';
    choices = spanish ? TALK_CHOICES_ES : TALK_CHOICES;
    if (askedLocation) state.locationAsks--;   // the talk-or-help question replaced the location question
  }

  // A short, warm bridge before a location question, so it never feels like a form.
  let bridge = '';
  if (q.type && !hasPlace && !empathy && askedLocation && state.locationAsks === 1) {
    bridge = q.type === 'food' && /hungry|starving|haven'?t eaten|no food/i.test(last)
      ? "I'm sorry you're hungry. I can help you find food."
      : q.type === 'food' && /thirst/i.test(last)
        ? "I'm sorry you're thirsty. I can help you find water and food."
        : `I can help you find ${need}.`;
  }
  const urgent = hospital ? 'If this is an emergency, call 911.' : '';

  // 5. Write it: the model's empathy line (if any), with a fixed fallback.
  const lang = q.language && !/english/i.test(q.language) ? q.language : '';
  let caring = '';
  if (modelUp && empathy) {
    try {
      caring = await chat([
        { role: 'system', content: REPLY_PROMPT },
        { role: 'user', content: `Conversation:
${convo}

What to say: ${empathy} One or two sentences only.
Reply in the same language as the person's last message, which was: "${last.slice(0, 300)}"` },
      ], { maxTokens: 100 });
    } catch { modelUp = false; }
  }
  caring = caringOnly(caring);
  if (!caring && empathy) {
    caring = angry ? "It sounds like you've been turned away a lot. That's exhausting." : 'Thank you for telling me. That sounds really hard.';
  }
  const translate = async (text: string) => {
    if (!text || !lang || !modelUp) return text;
    try {
      return await chat([{ role: 'user', content: `Translate into ${lang}. Keep the meaning exactly and keep it simple. Output only the translation.\n\n${text}` }], { maxTokens: 160 }) || text;
    } catch { return text; }   // English rather than nothing
  };
  // Order: safety first, then the caring words, then the one question.
  // The small model sometimes answers in English anyway, so non-English replies are translated as a whole.
  const reply = [safetyWords, await translate(urgent), await translate(caring.trim()), await translate([statement, bridge, question].filter(Boolean).join(' '))].filter(Boolean).join(' ');
  return { reply, results, alerts, ...box, choices, resources: disasterResources, state };
}
