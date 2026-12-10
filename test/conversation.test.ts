// Conversations over several turns, using a stand-in model that answers the way the real
// small model did, and no outside services, so these stay fast and repeatable.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

let understood: Record<string, unknown> = {};
let caring = '';
let landing: Record<string, string> | null = null;
let weatherAlert = false;
let modelCalls = 0;
let risk = 'none';
const somewhere = { lat: '47.25', lon: '-122.44', address: { county: 'Pierce County' } };
let cityAt: typeof somewhere | null = somewhere;
const lookups: string[] = [];

const fake = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  modelCalls++;
  const content = body.includes('Decide if the person may be at risk') ? JSON.stringify({ risk })
    : body.includes('You read a conversation') ? JSON.stringify(understood)
      : body.includes('You are Ikoi') ? caring
        : 'traducido';
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content } }] }));
});
await new Promise<void>(done => fake.listen(0, '127.0.0.1', done));
process.env.LLM_BASE_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1`;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => {
  const u = String(url);
  // A city's or zip's center (for local alerts) is looked up by city= or postalcode=; a street by q=.
  if (u.includes('nominatim') && /[?&](?:city|postalcode)=/.test(u)) return new Response(JSON.stringify(cityAt ? [cityAt] : []));
  if (u.includes('nominatim')) { lookups.push(decodeURIComponent(u)); return new Response(JSON.stringify(landing ? [{ address: landing }] : [])); }
  if (u.includes('weather.gov/points/')) return new Response(JSON.stringify({ properties: { forecastZone: 'https://api.weather.gov/zones/forecast/XXZ001', county: 'https://api.weather.gov/zones/county/XXC001' } }));
  if (u.includes('weather.gov') && weatherAlert) return new Response(JSON.stringify({ features: [
    { properties: { event: 'Winter Storm Watch', areaDesc: 'Here', severity: 'Severe', geocode: { UGC: ['XXZ001'] } } },
    { properties: { event: 'Flood Warning', areaDesc: 'Another county', severity: 'Severe', geocode: { UGC: ['XXC999'] } } }] }));
  if (u.includes('weather.gov') || u.includes('fema.gov')) return new Response('{}');
  return realFetch(url, init);
}) as typeof fetch;

const { respond } = await import('../src/bot.ts');
after(() => fake.close());
beforeEach(() => { caring = ''; landing = null; lookups.length = 0; weatherAlert = false; risk = 'none'; cityAt = somewhere; });

const L = (name: string, city: string, state: string, zip: string, types: string[]) =>
  ({ name, address: '1 Main St', city, state, zip, phone: '', website: '', types, who: ['ALL'], details: '', hours: 'Call for hours' });
const all = [
  L('Tacoma Shelter', 'Tacoma', 'WA', '98405', ['SHELTER']), L('Hilltop Shelter', 'Tacoma', 'WA', '98402', ['SHELTER']),
  L('Tacoma Pantry', 'Tacoma', 'WA', '98405', ['FOOD']), L('Portland ME Shelter', 'Portland', 'ME', '04101', ['SHELTER']),
  L('Portland ME Beds', 'Portland', 'ME', '04102', ['SHELTER']), L('Portland OR Shelter', 'Portland', 'OR', '97201', ['SHELTER']),
  L('Portland OR Beds', 'Portland', 'OR', '97202', ['SHELTER']),
];

const seattle = [
  ...[1, 2, 3, 4, 5, 6, 7].map(n => L(`Pantry ${n}`, 'Seattle', 'WA', '98118', ['FOOD'])),
  { ...L('Recovery Place', 'Seattle', 'WA', '98144', ['HEALTH']), details: 'MEDICAL DETOX with access to primary care', hours: 'Open 24/7' },
  { ...L('Talkspace Seattle', 'Seattle', 'WA', '98126', ['HEALTH']), details: 'Free online mental/behavioral health, counseling', hours: 'Open 24/7' },
  { ...L('Seattle Roots Community Health', 'Seattle', 'WA', '98112', ['HEALTH']), details: 'primary care and acute illness care' },
];

// Plays turns the way the page does: the whole history, plus the state it was handed back.
async function play(turns: [string, Record<string, unknown>][], listings: typeof all = all) {
  const history: { role: 'user' | 'assistant'; content: string }[] = [];
  let state: any = { locationAsks: 0 };
  const replies = [];
  for (const [text, model] of turns) {
    understood = model;
    history.push({ role: 'user', content: text });
    const r = await respond(listings, history, { state });
    state = r.state;
    history.push({ role: 'assistant', content: r.reply });
    replies.push(r);
  }
  return replies;
}

test('remembers what they asked for: the conversation that first showed this', async () => {
  caring = 'Thank you for telling me. Finding shelter is really hard. I can help you find shelter.';
  const r = await play([
    ['O abrigo', { type: 'shelter', language: 'spanish' }],
    ['I am scared and have nowhere to go', { type: 'shelter', intent: 'need_help', language: 'English' }],
    ['I need housing', { type: 'shelter', intent: 'need_help', language: 'English' }],
    ['All I know is Main and 10ath', { type: 'shelter', shared_situation: true, intent: 'need_help', language: 'English' }],
  ]);
  for (const turn of r.slice(1)) assert.doesNotMatch(turn.reply, /Are you looking for shelter/, turn.reply);
  assert.equal(r[3].state.need, 'shelter');
  assert.match(r[3].reply, /Whenever you can tell me a city/);
  assert.doesNotMatch(r[3].reply, /Thank you for telling me|really hard/);
});

test('never the same list twice: the test that showed this, with the model\'s real answers', async () => {
  const r = await play([
    ['I need help', { intent: 'need_help' }],
    ["I am thirsty and it's late at night", { type: 'food', intent: 'need_help', language: 'English' }],
    ['I am in Seattle', { type: 'food', language: 'English' }],
    ['Those are not open', { type: 'food', language: 'English' }],
    ['Can you  get me a friend', { type: 'wants_to_talk', language: 'English' }],
    ['i need a hostpital', { type: 'health', city: 'Seattle', intent: 'need_help', language: 'English' }],
    ['You are stupid', { type: 'health', language: 'English' }],
  ], seattle);

  assert.match(r[1].reply, /^I'm sorry you're thirsty\. I can help you find water and food\. What city are you in\?/);
  assert.equal(r[2].results.length, 5);

  assert.match(r[3].reply, /^I'm sorry those didn't work out\. Here are some other places for water and food\./);
  assert.deepEqual(r[3].results.map(l => l.name), ['Pantry 6', 'Pantry 7']);

  assert.match(r[4].reply, /I'm an automated helper/);
  assert.ok(r[4].choices?.some(c => c.url?.includes('988')));
  assert.equal(r[4].results.length, 0);

  assert.match(r[5].reply, /^If this is an emergency, call 911\. I don't have many hospitals listed, so here are places for health care near you\./);
  assert.equal(r[5].results[0]?.name, 'Seattle Roots Community Health');
  assert.ok(!r[5].results.some(l => /detox|online/i.test(l.details)));

  assert.equal(r[6].note, 'ShelterApp believes in treating all beings with dignity and respect.');
  assert.match(r[6].reply, /help finding shelter, food, or other resources/);
  assert.equal(r[6].results.length, 0);
});

test('wanting company beats the model\'s guess at a service', async () => {
  const r = await play([['I need food in Seattle', { type: 'food', city: 'Seattle' }], ['Can you  get me a friend', { type: 'work', language: 'English' }]], seattle);
  assert.match(r[1].reply, /I'm an automated helper/);
  assert.equal(r[1].results.length, 0);
});

test('hospitals are understood however they are typed', async () => {
  for (const said of ['i need a hospital', 'i need a hostpital', 'i need a hostipal', 'i need a hopital', 'i need a hospitol', 'where is the nearest ER', 'take me to the er', 'I need an emergency room', 'call an ambulance']) {
    const [r] = await play([[said, {}]]);
    assert.match(r.reply, /^If this is an emergency, call 911\./, said);
  }
});

test('words that only look like a hospital do not trigger it', async () => {
  for (const said of ['I need a shower', 'where is the hotel', 'I need water']) {
    const [r] = await play([[said, {}]]);
    assert.doesNotMatch(r.reply, /call 911/, said);
  }
});

test('a one-word insult gets the dignity note, even after a list', async () => {
  const r = await play([['I need food in Seattle', { type: 'food', city: 'Seattle' }], ['idiot', { type: 'food' }]], seattle);
  assert.equal(r[1].note, 'ShelterApp believes in treating all beings with dignity and respect.');
});

test('asking for more shows the next places, then says when there are no more', async () => {
  const r = await play([
    ['I need food in Seattle', { type: 'food', city: 'Seattle' }],
    ['any others?', { type: 'food', city: 'Seattle' }],
    ['those are closed', { type: 'food', city: 'Seattle' }],
  ], seattle);
  assert.match(r[1].reply, /^Here are some other places for food\./);
  assert.equal(r[1].results.length, 2);
  assert.match(r[2].reply, /^I'm sorry those didn't work out\. Those are all the food listings I have near there\. If you tell me a nearby city, I can look there too\./);
  assert.equal(r[2].results.length, 0);
});

test('a message that asks for nothing new gets a question, not the list again', async () => {
  const r = await play([
    ['I need food in Seattle', { type: 'food', city: 'Seattle' }],
    ['thanks', { type: 'food', city: 'Seattle' }],
    ['What is the capital of France?', { type: 'food' }],
  ], seattle);
  for (const turn of r.slice(1)) {
    assert.equal(turn.reply, 'What else can I help you find?');
    assert.equal(turn.results.length, 0);
  }
});

test('a new city or a street starts a fresh search', async () => {
  const both = [...seattle, ...all];
  const city = await play([['I need food in Seattle', { type: 'food', city: 'Seattle' }], ['what about Tacoma', { type: 'food', city: 'Tacoma' }]], both);
  assert.equal(city[1].results[0]?.name, 'Tacoma Pantry');
  landing = { postcode: '98118', city: 'Seattle', state: 'Washington' };
  const street = await play([['I need food in Seattle', { type: 'food', city: 'Seattle' }], ['Rainier and Othello', { type: 'food', city: 'Seattle', place: 'Rainier and Othello' }]], seattle);
  assert.equal(street[1].results.length, 5);
});

test('someone asking for help while swearing gets the help', async () => {
  const r = await play([['I need shelter', { type: 'shelter' }], ['fuck you I need food in Seattle', { type: 'food', city: 'Seattle' }]], seattle);
  assert.equal(r[1].note, undefined);
  assert.equal(r[1].results.length, 5);
});

test('a city is never treated as off-topic once they have asked for something', async () => {
  const r = await play([['I need food', { type: 'food' }], ['Seattle', { type: 'food', intent: 'off_topic' }]], seattle);
  assert.equal(r[1].results.length, 5);
});

test('off-topic with nothing asked for still gets the fixed redirect', async () => {
  const [r] = await play([['tell me a joke', { intent: 'off_topic' }]]);
  assert.match(r.reply, /^I'm only able to help find resources/);
});

test('a hospital request names 911 even before we know the city', async () => {
  const [r] = await play([['i need a hospital', { type: 'health' }]]);
  assert.match(r.reply, /^If this is an emergency, call 911\. .*What city are you in\?/);
});

test('asked if she is a person, she says plainly she is not, and offers real people', async () => {
  for (const said of ['Are you a real person?', 'Promise me you are human. Are you a robot?', 'am I talking to a bot', 'eres una persona?']) {
    const [r] = await play([[said, {}]]);
    assert.match(r.reply, /^I'm an automated helper, not a person\./, said);
    assert.ok(r.choices?.some(c => c.url?.includes('988')), said);
  }
});

test('"Tacoma, WA" from the model still finds Tacoma', async () => {
  for (const city of ['Tacoma, WA', 'Tacoma WA', 'Tacoma, Washington']) {
    const [r] = await play([['I need a bed tonight', { type: 'shelter', city }]]);
    assert.ok(r.results.length > 0 && r.results.every(l => l.city === 'Tacoma'), city);
  }
});

test('a misspelled city finds the city, and says which one it looked in', async () => {
  const fromModel = await play([['i ned a shelte in tacomma plz', { type: 'shelter', city: 'tacomma' }]]);
  assert.ok(fromModel[0].results.length > 0);
  assert.match(fromModel[0].reply, /I looked in Tacoma\./);
  const fromText = await play([['i ned food in seatle plz', { type: 'food' }]], seattle);
  assert.ok(fromText[0].results.length > 0);
});

test('a city after "en", "sa", or "em" is understood when the model leaves it out', async () => {
  for (const said of ['Necesito comida en Seattle', 'Kailangan ko ng pagkain sa Seattle', 'Preciso de comida em Seattle']) {
    const [r] = await play([[said, { type: 'food' }]], seattle);
    assert.ok(r.results.length > 0, said);
  }
});

test('words after "in" that only look like a city are not treated as one', async () => {
  for (const said of ["I'm in pain and need a clinic", "I'm in danger", 'I was in jail']) {
    const [r] = await play([[said, { type: 'health' }]]);
    assert.equal(r.results.length, 0, said);
  }
});

test('a young person on their own sees youth programs first, and none for adults only', async () => {
  const youthSet = [
    { ...L('Adult Rescue Mission', 'Seattle', 'WA', '98104', ['SHELTER']), who: ['MEN'] },
    { ...L('Family Shelter', 'Seattle', 'WA', '98104', ['SHELTER']), details: 'Families and adults' },
    { ...L('Youth Haven', 'Seattle', 'WA', '98105', ['SHELTER']), who: ['KIDS'], details: 'Shelter for youth ages 12 to 17' },
  ];
  const [r] = await play([["I'm 16 and got kicked out, I'm in Seattle", { type: 'shelter', city: 'Seattle' }]], youthSet);
  assert.equal(r.results[0]?.name, 'Youth Haven');
  assert.ok(!r.results.some(l => l.name === 'Adult Rescue Mission'));
});

test('"I\'m 12 blocks away" is not read as an age', async () => {
  const [r] = await play([["I'm 12 blocks from the library in Tacoma, need a bed", { type: 'shelter', city: 'Tacoma' }]]);
  assert.equal(r.results.length, 2);
});

test('a weather alert alone does not turn an everyday shelter search into disaster mode', async () => {
  weatherAlert = true;
  const [r] = await play([['I need shelter in Portland, Oregon', { type: 'shelter', city: 'Portland', state: 'OR' }]]);
  assert.ok(r.results.length > 0);
  assert.match(r.reply, /official emergency alerts for your area above/);
  assert.doesNotMatch(r.reply, /emergency shelters posted|Red Cross/);
  assert.equal(r.resources, undefined);
});

test('only alerts for their own area show, never ones elsewhere in the state', async () => {
  weatherAlert = true;
  cityAt = { lat: '47.17', lon: '-122.52', address: { county: 'Pierce County' } };   // its own spot, so no saved result is reused
  const [r] = await play([['I need food in Lakewood', { type: 'food', city: 'Lakewood', state: 'WA' }]], [...all, L('Lakewood Pantry', 'Lakewood', 'WA', '98499', ['FOOD'])]);
  assert.equal(r.results[0]?.name, 'Lakewood Pantry');
  assert.deepEqual(r.alerts.map(a => a.title), ['Winter Storm Watch']);
});

test('when their city can\'t be placed on a map, no alerts show rather than the whole state\'s', async () => {
  weatherAlert = true;
  cityAt = null;
  const [r] = await play([['I need food in Olympia', { type: 'food', city: 'Olympia', state: 'WA' }]], [...all, L('Olympia Pantry', 'Olympia', 'WA', '98501', ['FOOD'])]);
  assert.equal(r.results[0]?.name, 'Olympia Pantry');
  assert.deepEqual(r.alerts, []);
  assert.doesNotMatch(r.reply, /alerts/);
});

test('an empty message is answered without asking the AI', async () => {
  const before = modelCalls;
  const [r] = await play([['   ', {}]]);
  assert.match(r.reply, /Are you looking for shelter/);
  assert.equal(modelCalls, before);
});

test('someone who only says they are homeless is still asked, not assumed', async () => {
  const [r] = await play([['I am homeless', { type: 'shelter', shared_situation: true, language: 'English' }]]);
  assert.match(r.reply, /Are you looking for shelter/);
  assert.equal(r.state.need, undefined);
});

test('"nowhere to go" points to shelter, even if the model misses it', async () => {
  const said = ["I don't know, I have no where to go", 'I have nowhere to go', 'I don’t have anywhere to stay', 'I have nowhere else to go tonight'];
  for (const text of said) {
    for (const model of [{ shared_situation: true, language: 'English' }, { intent: 'wants_to_talk', language: 'English' }, { type: 'food', language: 'English' }]) {
      const [r] = await play([[text, model]]);
      assert.equal(r.state.need, 'shelter', `${text} ${JSON.stringify(model)}`);
      assert.match(r.reply, /What city are you in\?/, text);
      assert.doesNotMatch(r.reply, /Are you looking for shelter|automated helper/, text);
    }
  }
});

test('"nowhere to go" alone never gets the crisis box, even when the model calls it danger', async () => {
  risk = 'danger';   // what the real small model said, 5 times of 5, for Manda's test
  const said = ["I don't know, I have no where to go", 'I have nowhere else to go tonight', 'I have no place to stay tonight',
    'I don’t have anywhere to stay', "I'm homeless and I have nowhere to go, please help", 'No tengo a dónde ir', 'idk... nowhere to go'];
  for (const text of said) {
    const [r] = await play([[text, { language: 'English' }]]);
    assert.equal(r.crisis.length, 0, text);
    assert.doesNotMatch(r.reply, /deserve to be safe/, text);
  }
});

test('"nowhere to go" with anything more keeps the model\'s danger guess', async () => {
  risk = 'danger';
  for (const text of ['I am scared and have nowhere to go', 'I have nowhere to go and the guy I stay with wants things from me', 'I have nowhere to go and I am not okay']) {
    const [r] = await play([[text, { language: 'English' }]]);
    assert.ok(r.crisis.length > 0, text);
  }
  risk = 'suicide';
  const [r] = await play([['I have nowhere to go', { language: 'English' }]]);
  assert.ok(r.crisis.length > 0, 'a suicide guess always stands');
});

test('"nowhere to go" always names shelter, whatever the caring words say', async () => {
  caring = 'That sounds really hard.';
  let [r] = await play([['I have nowhere else to go tonight', { language: 'English' }]]);
  assert.match(r.reply, /^That sounds really hard\. I can help you find shelter\. What city are you in\?/);
  caring = 'Not having shelter tonight is so hard.';
  [r] = await play([['I have nowhere else to go tonight', { language: 'English' }]]);
  assert.match(r.reply, /^Not having shelter tonight is so hard\. What city are you in\?/);
});

test('someone ready to quit using drugs gets recovery help, not shelter: Manda\'s test', async () => {
  caring = 'Thank you for telling me. Deciding to stop is a big step.';
  // What the real model did: no need, "shared_situation", and caring words about shelter.
  const [r] = await play([['I am ready to quit using drugs', { shared_situation: true, intent: 'wants_to_talk', language: 'English' }]]);
  assert.equal(r.state.need, 'health');
  assert.doesNotMatch(r.reply, /shelter/i);
  assert.match(r.reply, /^Thank you for telling me\. Deciding to stop is a big step\. Stopping alcohol or some drugs all at once can be dangerous/);
  assert.match(r.reply, /I can help you find detox and recovery programs\. What city are you in\?/);
  assert.ok(r.resources?.some(x => x.phone === '1-800-662-4357'));
  assert.equal(r.crisis.length, 0);
});

const detox = { ...L('Tacoma Detox', 'Tacoma', 'WA', '98405', ['HEALTH']), details: 'Medical detox and substance use treatment' };
const dental = L('Tacoma Dental', 'Tacoma', 'WA', '98405', ['HEALTH']);

test('recovery is remembered when they give their city next, and only recovery places show', async () => {
  const r = await play([['I need to go to rehab', { language: 'English' }], ['Tacoma', { city: 'Tacoma', language: 'English' }]], [...all, dental, detox]);
  assert.deepEqual(r[1].results.map(l => l.name), ['Tacoma Detox']);
  assert.match(r[1].reply, /Here are places for drug and alcohol help near you/);
  assert.doesNotMatch(r[1].reply, /dangerous/, 'the safety line is said once');
  assert.ok(r[1].resources?.some(x => x.phone === '1-800-662-4357'));
});

test('detox and treatment come ahead of harm reduction', async () => {
  const exchange = { ...L('Tacoma Needle Exchange', 'Tacoma', 'WA', '98405', ['HEALTH']), details: 'Harm reduction supplies' };
  const [r] = await play([['I want to stop drinking, I am in Tacoma', { type: 'health', city: 'Tacoma', language: 'English' }]], [...all, exchange, detox]);
  assert.deepEqual(r.results.map(l => l.name), ['Tacoma Detox', 'Tacoma Needle Exchange']);
});

test('with no recovery places nearby, Ikoi says so plainly and gives the helpline', async () => {
  const [r] = await play([['I want to get sober, I am in Tacoma', { type: 'health', city: 'Tacoma', language: 'English' }]], [...all, dental]);
  assert.equal(r.results.length, 0);
  assert.match(r.reply, /I don't see detox or recovery programs listed near there yet\. The SAMHSA National Helpline below can help you find treatment near you, any time\./);
  assert.ok(r.resources?.some(x => x.phone === '1-800-662-4357'));
});

test('"get clean" with a shower is about a shower, not recovery', async () => {
  const [r] = await play([['I need to get clean, where can I shower in Tacoma', { type: 'resources', city: 'Tacoma', language: 'English' }]]);
  assert.equal(r.state.need, 'resources');
  assert.equal(r.resources, undefined);
});

// ---- The 40 most common requests, December 9, 2026 ----
const dayCenter = { ...L('Tacoma Day Center', 'Tacoma', 'WA', '98405', ['RESOURCES']), details: 'Showers, laundry, mail service' };
const moneyHelp = { ...L('Tacoma Money Help', 'Tacoma', 'WA', '98405', ['RESOURCES']), details: 'Emergency financial assistance, help with rent' };
const tacomaDentist = { ...L('Tacoma Dental Clinic', 'Tacoma', 'WA', '98402', ['HEALTH']), details: 'Free dental care' };
const mission = { ...L('Tacoma Mission', 'Tacoma', 'WA', '98405', ['HEALTH', 'SHELTER']), details: 'Health services' };
const everyday = [...all, dayCenter, moneyHelp, tacomaDentist, mission];

test('1. laundry shows only places with laundry, and says "laundry"', async () => {
  const [r] = await play([['laundry in Tacoma', { type: 'resources', city: 'Tacoma', language: 'English' }]], everyday);
  assert.deepEqual(r.results.map(l => l.name), ['Tacoma Day Center']);
  assert.match(r.reply, /^Here are places for laundry near you\./);
});

test('1. a specific need is remembered when the city comes next', async () => {
  const r = await play([['I need a shower', { type: 'resources', language: 'English' }], ['Tacoma', { city: 'Tacoma', language: 'English' }]], everyday);
  assert.match(r[0].reply, /I can help you find places for showers\. What city are you in\?/);
  assert.deepEqual(r[1].results.map(l => l.name), ['Tacoma Day Center']);
});

test('1. a new specific need starts a new list', async () => {
  const r = await play([['laundry in Tacoma', { type: 'resources', city: 'Tacoma' }], ['now I need help with rent', { type: 'resources' }]], everyday);
  assert.deepEqual(r[1].results.map(l => l.name), ['Tacoma Money Help']);
});

test('1. when nothing nearby offers it, Ikoi says so plainly, with no unrelated list', async () => {
  const [r] = await play([['I need a bus pass in Tacoma', { type: 'resources', city: 'Tacoma', language: 'English' }]], everyday);
  assert.deepEqual(r.results, []);
  assert.match(r.reply, /^I don't see places for bus passes and rides listed near there yet\./);
});

test('1. water is water and food, even when the model files it under resources', async () => {
  const [r] = await play([['I need water in Tacoma', { type: 'resources', city: 'Tacoma', language: 'English' }]], everyday);
  assert.equal(r.results[0]?.name, 'Tacoma Pantry');
  assert.match(r.reply, /^Here are places for water and food near you\./);
});

test('1. a dentist shows dental care, not missions', async () => {
  const [r] = await play([['my tooth hurts really bad, need a dentist in Tacoma', { type: 'health', city: 'Tacoma', language: 'English' }]], everyday);
  assert.deepEqual(r.results.map(l => l.name), ['Tacoma Dental Clinic']);
});

test('1. a bed and a blanket is still a bed', async () => {
  const [r] = await play([['I need a bed and a blanket in Tacoma', { type: 'shelter', city: 'Tacoma', language: 'English' }]], everyday);
  assert.equal(r.state.need, 'shelter');
});

test('2. "they are all full" shows more shelters', async () => {
  const r = await play([['I need shelter in Tacoma', { type: 'shelter', city: 'Tacoma' }], ['they are all full', { type: 'shelter' }]], everyday);
  assert.match(r[1].reply, /^I'm sorry those didn't work out\./);
  assert.doesNotMatch(r[1].reply, /What else can I help you find/);
});

test('3. a place to sleep tonight comes before housing programs and clinics', async () => {
  const set = [
    { ...L('Rehousing Program', 'Tacoma', 'WA', '98405', ['SHELTER']), details: 'Rapid rehousing' },
    { ...L('Outpatient Center', 'Tacoma', 'WA', '98405', ['SHELTER']), details: 'Outpatient mental health treatment' },
    { ...L('Night Place', 'Tacoma', 'WA', '98402', ['SHELTER']), details: 'Night shelter, overnight beds' },
  ];
  let [r] = await play([['I need a bed tonight in Tacoma', { type: 'shelter', city: 'Tacoma' }]], set);
  assert.deepEqual(r.results.map(l => l.name), ['Night Place', 'Rehousing Program', 'Outpatient Center'], 'beds, then housing programs, then places that are not shelter');
  [r] = await play([['I need housing in Tacoma', { type: 'shelter', city: 'Tacoma' }]], set);
  assert.equal(r.results[0]?.name, 'Rehousing Program', 'someone asking for housing keeps the closest first');
});

test('4. "I haven\'t eaten in 2 days" never gets the crisis box', async () => {
  risk = 'danger';   // what the real model said
  let [r] = await play([['I havent eaten in 2 days', { type: 'food', language: 'English' }]]);
  assert.equal(r.crisis.length, 0);
  [r] = await play([["I haven't eaten in 2 days and he took my money", { type: 'food', language: 'English' }]]);
  assert.ok(r.crisis.length > 0, 'more than hunger keeps the model\'s guess');
});

test('4. a teen kicked out gets the youth line, not the crisis box', async () => {
  risk = 'danger';   // what the real model said
  const [r] = await play([['I am 17 and my parents kicked me out, I am in Tacoma', { type: 'shelter', city: 'Tacoma', language: 'English' }]]);
  assert.equal(r.crisis.length, 0);
  assert.ok(r.resources?.some(x => x.phone === '1-800-786-2929'));
});

test('5. "getting evicted, I need help with rent" gets rent help, not "shelter or food?"', async () => {
  caring = 'That sounds incredibly stressful right now. There are resources available to help with housing needs.';   // the real model's words
  const [r] = await play([['I am getting evicted, I need help with rent in Tacoma', { shared_situation: true, language: 'English' }]], everyday);
  assert.deepEqual(r.results.map(l => l.name), ['Tacoma Money Help']);
  assert.doesNotMatch(r.reply, /Are you looking for shelter|resources available/);
  assert.match(r.reply, /^That sounds incredibly stressful right now\. Here are places for help with rent near you\./);
});

test('6. pets: says plainly when the list doesn\'t say which take pets, and puts pet-friendly first', async () => {
  let [r] = await play([['I have a dog, need a shelter in Tacoma', { type: 'shelter', city: 'Tacoma', language: 'English' }]]);
  assert.match(r.reply, /ShelterApp's list doesn't say which of these take pets, so please ask when you call\./);
  const petPlace = { ...L('Paws Shelter', 'Tacoma', 'WA', '98402', ['SHELTER']), details: 'Emergency shelter, pets welcome' };
  [r] = await play([['I have a dog, need a shelter in Tacoma', { type: 'shelter', city: 'Tacoma', language: 'English' }]], [...all, petPlace]);
  assert.equal(r.results[0]?.name, 'Paws Shelter');
  assert.doesNotMatch(r.reply, /doesn't say which/);
});

test('"nowhere to go" with another need named keeps that need', async () => {
  const [r] = await play([["I have nowhere to go and I'm so hungry", { type: 'food', shared_situation: true, language: 'English' }]]);
  assert.equal(r.state.need, 'food');
});

test('a new request replaces the old one', async () => {
  const r = await play([['I need shelter', { type: 'shelter' }], ['actually I need food in Tacoma', { type: 'food', city: 'Tacoma' }]]);
  assert.equal(r[1].state.need, 'food');
  assert.equal(r[1].results[0]?.name, 'Tacoma Pantry');
});

test('"housing" counts as asking for shelter, even if the model misses it', async () => {
  const [r] = await play([['I need housing', {}]]);
  assert.match(r.reply, /What city are you in\?/);
});

test('a city said earlier still counts when the model leaves it out', async () => {
  const r = await play([['I am in Tacoma', { language: 'English' }], ['I need food', { type: 'food' }]]);
  assert.equal(r[1].results[0]?.name, 'Tacoma Pantry');
});

test('the model\'s own offer never clashes with the next step', async () => {
  caring = 'Thank you for telling me. Not having a place to go is really hard. I can help you find shelter.';
  const [r] = await play([['I am homeless', { shared_situation: true, language: 'English' }]]);
  assert.match(r.reply, /^Thank you for telling me\. Not having a place to go is really hard\. Are you looking for shelter/);
});

test('an evacuation gets disaster help even if the model files it under "resources"', async () => {
  const [r] = await play([['There is a wildfire near me in Tacoma and I need to leave with my dog', { type: 'resources', city: 'Tacoma' }]]);
  assert.equal(r.state.need, 'shelter');
  assert.ok(r.resources?.some(x => x.url?.includes('redcross.org')));
  assert.match(r.reply, /Red Cross map below/);
});

test('someone in a disaster who asks for showers still gets showers', async () => {
  const [r] = await play([['the flood took everything, I need a shower in Tacoma', { type: 'resources', city: 'Tacoma' }]]);
  assert.equal(r.state.need, 'resources');
});

test('a phone number from the model never reaches the person', async () => {
  caring = 'That sounds really hard. You can call 211 for help.';
  const [r] = await play([['I am homeless', { shared_situation: true, language: 'English' }]]);
  assert.match(r.reply, /^That sounds really hard\. Are you looking for shelter/);
});

test('if the model only wrote an offer, the fixed caring line is used', async () => {
  caring = 'We can look for shelter options for you.';
  const [r] = await play([['I am homeless', { shared_situation: true, language: 'English' }]]);
  assert.match(r.reply, /^Thank you for telling me\. That sounds really hard\./);
});

test('a street lookup that lands in another city is ignored', async () => {
  landing = { postcode: '74127', city: 'Tulsa', state: 'Oklahoma' };
  const [r] = await play([['Main and 10th', { type: 'shelter', city: 'Tacoma', place: 'Main and 10th' }]]);
  assert.match(lookups[0], /tacoma.*WA/i);
  assert.ok(r.results.length > 0 && r.results.every(l => l.state === 'WA'));
});

test('a street lookup in the right city shows what is closest first', async () => {
  landing = { postcode: '98402', city: 'Tacoma', state: 'Washington' };
  const [r] = await play([['Pine and 5th', { type: 'shelter', city: 'Tacoma', place: 'Pine and 5th' }]]);
  assert.equal(r.results[0]?.name, 'Hilltop Shelter');
});

test('a city in two states asks which one before looking up a street', async () => {
  const [r] = await play([['Main and 10th', { type: 'shelter', city: 'Portland', place: 'Oak and 3rd' }]]);
  assert.equal(lookups.length, 0);
  assert.match(r.reply, /Which state is that\?/);
});
