import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addCandidate, getCandidate, getSettings, listSequences, openDb, saveSequence, updateCandidate } from '../src/db.js';
import { processCandidate } from '../src/engine.js';
import { render } from '../src/templates.js';
import { Worker, budgets, nextWindowStart, withinWorkHours } from '../src/worker.js';
import { mapCsvRow, parseCsv } from '../src/csv.js';
import { buildSearchUrl, normalizeLinkedInUrl } from '../src/server.js';

const DAY = 86400000;

/** Nep-LinkedIn in het geheugen: houdt bij wat er "verstuurd" is. */
function fakeDriver(profile = {}) {
  const d = {
    profile: { name: 'Jan Jansen', headline: 'Developer', connection: 'geen', ...profile },
    reply: { replied: false },
    invites: [],
    messages: [],
    dryCalls: 0,
    async inspectProfile() {
      return { ...d.profile };
    },
    async checkReply() {
      return d.reply;
    },
    async sendInvite(note, { dryRun }) {
      if (dryRun) return void (d.dryCalls += 1);
      d.invites.push(note);
      d.profile.connection = 'uitgenodigd';
    },
    async sendMessage(text, { dryRun }) {
      if (dryRun) return void (d.dryCalls += 1);
      d.messages.push(text);
    },
  };
  return d;
}

function setup({ dryRun = false, candidate = {} } = {}) {
  const db = openDb(':memory:');
  const seq = listSequences(db)[0];
  const t0 = new Date('2026-03-02T10:00:00');
  const { id } = addCandidate(db, {
    name: 'Jan Jansen',
    linkedin_url: 'https://www.linkedin.com/in/jan/',
    vacancy: 'Java Developer',
    ...candidate,
  });
  updateCandidate(db, id, { status: 'in_reeks', sequence_id: seq.id, step_index: 0, next_action_at: t0.toISOString() });
  const settings = { ...getSettings(db), dry_run: dryRun, sender_name: 'Robin' };
  const run = (driver, now, extra = {}) =>
    processCandidate({ db, driver, candidate: getCandidate(db, id), settings, now, ...extra });
  return { db, id, t0, settings, run, get: () => getCandidate(db, id) };
}

const events = (db, id) => db.prepare('SELECT type, detail FROM events WHERE candidate_id = ? ORDER BY id').all(id);

test('volledige reeks: uitnodiging, wachten, twee berichten, daarna reactie', async () => {
  const { db, id, t0, run, get } = setup();
  const driver = fakeDriver();

  assert.equal((await run(driver, t0)).outcome, 'invited');
  assert.equal(driver.invites.length, 1);
  assert.match(driver.invites[0], /^Hoi Jan, .*Java Developer/);
  let c = get();
  assert.equal(c.connection, 'uitgenodigd');
  assert.equal(c.step_index, 1);
  assert.equal(c.next_action_at, new Date(t0.getTime() + DAY).toISOString());

  // Nog niet geaccepteerd: er gaat geen bericht uit.
  const t1 = new Date(t0.getTime() + DAY);
  assert.equal((await run(driver, t1)).outcome, 'waiting');
  assert.equal(driver.messages.length, 0);

  // Geaccepteerd: eerste bericht.
  driver.profile.connection = 'verbonden';
  const t2 = new Date(t0.getTime() + 2 * DAY);
  assert.equal((await run(driver, t2)).outcome, 'messaged');
  assert.match(driver.messages[0], /dank voor het connecten/);
  assert.match(driver.messages[0], /Groet, Robin$/);
  c = get();
  assert.equal(c.step_index, 2);
  assert.equal(c.next_action_at, new Date(t2.getTime() + 5 * DAY).toISOString());

  // Opvolgbericht, daarna is de reeks klaar.
  const t3 = new Date(t2.getTime() + 5 * DAY);
  assert.equal((await run(driver, t3)).outcome, 'messaged');
  assert.equal(driver.messages.length, 2);
  assert.equal(get().status, 'wacht_op_reactie');

  // De kandidaat reageert: status wordt bijgewerkt en er gaat niets meer uit.
  driver.reply = { replied: true, text: 'Klinkt interessant!' };
  assert.equal((await run(driver, new Date(t3.getTime() + DAY))).outcome, 'replied');
  c = get();
  assert.equal(c.status, 'gereageerd');
  assert.equal(c.next_action_at, null);
  assert.equal((await run(driver, new Date(t3.getTime() + 2 * DAY))).outcome, 'skipped');
  assert.equal(driver.messages.length, 2);
  assert.deepEqual(
    events(db, id).map((e) => e.type),
    ['toegevoegd', 'uitnodiging_verstuurd', 'verbonden', 'bericht_verstuurd', 'bericht_verstuurd', 'reactie'],
  );
});

test('reactie tussen twee berichten stopt de reeks', async () => {
  const { t0, run, get } = setup();
  const driver = fakeDriver({ connection: 'verbonden' });
  assert.equal((await run(driver, t0)).outcome, 'messaged'); // al verbonden: uitnodiging wordt overgeslagen
  assert.equal(driver.invites.length, 0);
  driver.reply = { replied: true, text: 'Bel me maar' };
  assert.equal((await run(driver, new Date(t0.getTime() + 5 * DAY))).outcome, 'replied');
  assert.equal(driver.messages.length, 1);
  assert.equal(get().status, 'gereageerd');
});

test('testmodus verstuurt niets en verandert de voortgang niet', async () => {
  const { db, id, t0, run, get } = setup({ dryRun: true });
  const driver = fakeDriver();
  assert.equal((await run(driver, t0)).outcome, 'dry_run');
  assert.equal(driver.invites.length, 0);
  assert.equal(driver.dryCalls, 1);
  const c = get();
  assert.equal(c.step_index, 0);
  assert.equal(c.status, 'in_reeks');
  assert.equal(c.connection, 'geen');
  assert.match(events(db, id).at(-1).detail, /^Testmodus, uitnodiging niet verstuurd: Hoi Jan/);
});

test('ontbrekend veld: bericht gaat niet uit en kandidaat krijgt aandacht', async () => {
  const { t0, run, get } = setup({ candidate: { vacancy: '' } });
  const driver = fakeDriver();
  const r = await run(driver, t0);
  assert.equal(r.outcome, 'attention');
  assert.match(r.message, /vacature/);
  assert.equal(driver.invites.length, 0);
  assert.equal(get().status, 'aandacht');
});

test('te lange notitie wordt niet afgekapt maar tegengehouden', async () => {
  const { t0, run, settings } = setup({ candidate: { vacancy: 'x'.repeat(300) } });
  const driver = fakeDriver();
  const r = await run(driver, t0);
  assert.equal(r.outcome, 'attention');
  assert.match(r.message, new RegExp(`maximaal ${settings.invite_note_max}`));
  assert.equal(driver.invites.length, 0);
});

test('daglimiet: niets versturen en morgen opnieuw proberen', async () => {
  const { t0, run, get } = setup();
  const driver = fakeDriver();
  const retry = new Date('2026-03-03T09:00:00');
  const r = await run(driver, t0, { budget: { invites: 0, messages: 5 }, limitRetryAt: retry });
  assert.equal(r.outcome, 'limit');
  assert.equal(driver.invites.length, 0);
  assert.equal(get().next_action_at, retry.toISOString());
  assert.equal(get().step_index, 0);
});

test('uitnodiging die niet wordt geaccepteerd loopt af', async () => {
  const { t0, run, get, settings } = setup();
  const driver = fakeDriver();
  await run(driver, t0);
  const late = new Date(t0.getTime() + (settings.invite_wait_days + 1) * DAY);
  assert.equal((await run(driver, late)).outcome, 'no_reply');
  assert.equal(get().status, 'geen_reactie');
  assert.equal(driver.messages.length, 0);
});

test('geen reactie na afloop van de reeks sluit de kandidaat af', async () => {
  const { db, id, t0, run, get, settings } = setup();
  const driver = fakeDriver({ connection: 'verbonden' });
  updateCandidate(db, id, { step_index: 2 });
  assert.equal((await run(driver, t0)).outcome, 'messaged');
  assert.equal(get().status, 'wacht_op_reactie');
  assert.equal((await run(driver, new Date(t0.getTime() + 2 * DAY))).outcome, 'checked');
  const late = new Date(t0.getTime() + (settings.reply_wait_days + 1) * DAY);
  assert.equal((await run(driver, late)).outcome, 'no_reply');
  assert.equal(get().status, 'geen_reactie');
});

test('bericht zonder connectie en zonder uitnodiging vraagt om aandacht', async () => {
  const { db, id, t0, run } = setup();
  const seqId = saveSequence(db, { name: 'Alleen bericht', steps: [{ type: 'message', delay_days: 0, template: 'Hoi {{voornaam}}' }] });
  updateCandidate(db, id, { sequence_id: seqId });
  const driver = fakeDriver();
  const r = await run(driver, t0);
  assert.equal(r.outcome, 'attention');
  assert.match(r.message, /Geen connectie/);
});

test('sjablonen: onbekende en lege variabelen worden gemeld', () => {
  const r = render('Hoi {{voornaam}} {{ Bedrijf }} {{onzin}}', { first_name: 'Jan' }, {});
  assert.equal(r.text, 'Hoi Jan');
  assert.deepEqual(r.missing, ['bedrijf']);
  assert.deepEqual(r.unknown, ['onzin']);
});

test('werktijden en limieten', () => {
  const db = openDb(':memory:');
  const s = getSettings(db);
  assert.equal(withinWorkHours(new Date('2026-03-02T10:00:00'), s), true); // maandag
  assert.equal(withinWorkHours(new Date('2026-03-02T18:00:00'), s), false);
  assert.equal(withinWorkHours(new Date('2026-03-07T10:00:00'), s), false); // zaterdag
  const next = nextWindowStart(new Date('2026-03-06T16:00:00'), s); // vrijdagmiddag -> maandag 09:00
  assert.equal(next.getDay(), 1);
  assert.equal(next.getHours(), 9);
  const b = budgets(db, s, new Date());
  assert.equal(b.invites, s.max_invites_per_day);
  assert.equal(b.messages, s.max_messages_per_day);
});

test('robot: verwerkt kandidaten, respecteert daglimiet en stopt na herhaalde fouten', async () => {
  const db = openDb(':memory:');
  const seq = listSequences(db)[0];
  const now = new Date('2026-03-02T10:00:00');
  const mk = (n) => {
    const { id } = addCandidate(db, { name: `Kandidaat ${n}`, linkedin_url: `https://www.linkedin.com/in/k${n}/`, vacancy: 'Tester' });
    updateCandidate(db, id, { status: 'in_reeks', sequence_id: seq.id, step_index: 0, next_action_at: new Date(now.getTime() - n * 1000).toISOString() });
    return id;
  };
  const idsList = [1, 2, 3].map(mk);
  db.prepare("INSERT INTO settings (key, value) VALUES ('dry_run', 'false'), ('max_invites_per_day', '2')").run();

  const driver = fakeDriver();
  driver.inspectProfile = async () => ({ name: 'X', headline: '', connection: 'geen' });
  const worker = new Worker({ db, browser: { run: (fn) => fn(driver) }, clock: () => now, sleep: async () => {} });
  worker.running = true;
  await worker.tick();
  await worker.tick();
  assert.equal(driver.invites.length, 2);
  await worker.tick(); // limiet van 2 bereikt: derde kandidaat blijft staan
  assert.equal(driver.invites.length, 2);
  assert.match(worker.status().message, /Daglimiet bereikt; 1 kandidaten/);
  assert.equal(getCandidate(db, idsList[0]).step_index, 0);

  // Fouten: drie op rij stopt de robot.
  db.prepare("UPDATE settings SET value = '50' WHERE key = 'max_invites_per_day'").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('max_invites_per_week', '500')").run();
  [4, 5].forEach(mk);
  driver.inspectProfile = async () => {
    throw new Error('Knop niet gevonden');
  };
  await worker.tick();
  await worker.tick();
  assert.equal(worker.status().running, true);
  await worker.tick();
  assert.equal(worker.status().running, false);
  assert.match(worker.status().message, /Drie fouten achter elkaar/);

  // Een fout die inloggen vereist stopt direct.
  const w2 = new Worker({ db, browser: { run: (fn) => fn(driver) }, clock: () => new Date(now.getTime() + 7 * 3600 * 1000 - 3600 * 1000), sleep: async () => {} });
  driver.inspectProfile = async () => {
    throw Object.assign(new Error('Je bent niet ingelogd'), { fatal: true });
  };
  w2.running = true;
  db.prepare("UPDATE candidates SET next_action_at = ? WHERE status = 'in_reeks'").run(new Date(now.getTime() - 1000).toISOString());
  await w2.tick();
  assert.equal(w2.status().running, false);
  assert.match(w2.status().message, /niet ingelogd/);
});

test('csv-import en url-normalisatie', () => {
  const rows = parseCsv('Naam;LinkedIn;Functie\n"Jansen, Jan";linkedin.com/in/jan-jansen?x=1;"Dev ""senior"""\n').map(mapCsvRow);
  assert.deepEqual(rows, [{ name: 'Jansen, Jan', linkedin_url: 'linkedin.com/in/jan-jansen?x=1', headline: 'Dev "senior"' }]);
  assert.equal(normalizeLinkedInUrl(rows[0].linkedin_url), 'https://www.linkedin.com/in/jan-jansen/');
  assert.equal(normalizeLinkedInUrl('https://nl.linkedin.com/in/Jan-J/details/'), 'https://www.linkedin.com/in/Jan-J/');
  assert.equal(normalizeLinkedInUrl('https://evil.example/in/jan'), null);
  assert.equal(normalizeLinkedInUrl('https://www.linkedin.com/company/acme'), null);
});

test('zoekopdracht opbouwen uit zoekwoorden en filters', () => {
  const plain = new URL(buildSearchUrl('https://www.linkedin.com', { keywords: ' java developer ' }));
  assert.equal(plain.origin + plain.pathname, 'https://www.linkedin.com/search/results/people/');
  assert.equal(plain.searchParams.get('keywords'), 'java developer');
  assert.equal(plain.searchParams.has('geoUrn'), false);
  assert.equal(plain.searchParams.has('network'), false);

  const full = new URL(buildSearchUrl('https://www.linkedin.com', { keywords: 'java developer', available: true, netherlands: true, secondDegree: true }));
  assert.equal(
    full.searchParams.get('keywords'),
    '(java developer) AND (freelance OR freelancer OR zzp OR interim OR beschikbaar OR "open to work")',
  );
  assert.equal(full.searchParams.get('geoUrn'), '["102890719"]');
  assert.equal(full.searchParams.get('network'), '["S"]');
});
