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
const lookups: string[] = [];

const fake = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  modelCalls++;
  const content = body.includes('Decide if the person may be at risk') ? '{"risk":"none"}'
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
  if (u.includes('nominatim')) { lookups.push(decodeURIComponent(u)); return new Response(JSON.stringify(landing ? [{ address: landing }] : [])); }
  if (u.includes('weather.gov') && weatherAlert) return new Response(JSON.stringify({ features: [{ properties: { event: 'Winter Storm Watch', areaDesc: 'Somewhere' } }] }));
  if (u.includes('weather.gov') || u.includes('fema.gov')) return new Response('{}');
  return realFetch(url, init);
}) as typeof fetch;

const { respond } = await import('../src/bot.ts');
after(() => fake.close());
beforeEach(() => { caring = ''; landing = null; lookups.length = 0; weatherAlert = false; });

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

  assert.match(r[3].reply, /^I'm sorry those didn't work out\. Here are some other places for food\./);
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
  assert.match(r.reply, /official emergency alerts for your state above/);
  assert.doesNotMatch(r.reply, /emergency shelters posted|Red Cross/);
  assert.equal(r.resources, undefined);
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
