import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { LinkedInDriver } from '../src/linkedin/driver.js';
import { startMock } from './mock-linkedin.js';

// Deze tests sturen een echte browser aan tegen de nagebouwde LinkedIn-pagina's uit mock-linkedin.js.
// Zet BROWSER_PATH als Chrome niet op de standaardplek staat.
const person = (name, extra = {}) => ({ name, headline: 'Developer bij Acme', connection: 'geen', thread: [], open: false, ...extra });

let mock;
let driver;
let profileDir;

before(async () => {
  mock = await startMock({
    jan: person('Jan Jansen'),
    mila: person('Mila Meer', { connectInMore: true }),
    john: person('John Smith', { lang: 'en' }),
    wacht: person('Wim Wacht', { connection: 'uitgenodigd' }),
    vera: person('Vera Verbonden', { connection: 'verbonden' }),
    rik: person('Rik Reageert', { connection: 'verbonden', thread: [{ from: 'me', text: 'Hoi Rik' }, { from: 'them', text: 'Ja, graag!' }] }),
    lim: person('Lia Limiet', { inviteLimit: true }),
    eerste: person('Eef Eerste', { headline: '1e monteur bij Garage' }),
  });
  profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'recruit-crm-test-'));
  driver = new LinkedInDriver({
    profileDir,
    headless: true,
    executablePath: process.env.BROWSER_PATH || undefined,
    args: process.env.BROWSER_ARGS ? process.env.BROWSER_ARGS.split(' ') : [],
    baseUrl: mock.base,
    timeout: 8000,
  });
  await driver.open();
});

after(async () => {
  await driver?.close();
  await mock?.close();
  if (profileDir) fs.rmSync(profileDir, { recursive: true, force: true });
});

test('herkent de connectiestatus op het profiel', async () => {
  assert.deepEqual(await driver.inspectProfile(mock.profileUrl('jan')), {
    name: 'Jan Jansen',
    headline: 'Developer bij Acme',
    connection: 'geen',
  });
  assert.equal((await driver.inspectProfile(mock.profileUrl('wacht'))).connection, 'uitgenodigd');
  assert.equal((await driver.inspectProfile(mock.profileUrl('vera'))).connection, 'verbonden');
  // "1e" in de kopregel mag niet als eerstegraads connectie worden gezien.
  assert.equal((await driver.inspectProfile(mock.profileUrl('eerste'))).connection, 'geen');
});

test('testmodus vult de uitnodiging in maar verstuurt niets', async () => {
  await driver.inspectProfile(mock.profileUrl('jan'));
  await driver.sendInvite('Hoi Jan, zullen we connecten?', { dryRun: true });
  assert.equal(mock.people.jan.connection, 'geen');
  assert.equal(await driver.page.locator('[role="dialog"]').count(), 0);
});

test('verstuurt een uitnodiging met notitie naar de juiste persoon', async () => {
  await driver.inspectProfile(mock.profileUrl('jan'));
  await driver.sendInvite('Hoi Jan, zullen we connecten?');
  assert.equal(mock.people.jan.connection, 'uitgenodigd');
  assert.equal(mock.people.jan.note, 'Hoi Jan, zullen we connecten?');
  assert.equal(mock.people.jan.invites, 1);
  assert.equal(mock.state.decoyInvites, 0, 'de connectieknop van iemand anders op de pagina is niet aangeraakt');
  assert.equal((await driver.inspectProfile(mock.profileUrl('jan'))).connection, 'uitgenodigd');
});

test('vindt "Connectie maken" onder de knop Meer en stuurt zonder notitie', async () => {
  await driver.inspectProfile(mock.profileUrl('mila'));
  await driver.sendInvite('');
  assert.equal(mock.people.mila.connection, 'uitgenodigd');
  assert.equal(mock.people.mila.note, '');
});

test('werkt ook met Engelstalige knoppen', async () => {
  await driver.inspectProfile(mock.profileUrl('john'));
  await driver.sendInvite('Hi John');
  assert.equal(mock.people.john.note, 'Hi John');
});

test('meldt de uitnodigingslimiet van LinkedIn als fout die de robot stopt', async () => {
  await driver.inspectProfile(mock.profileUrl('lim'));
  await assert.rejects(driver.sendInvite('Hoi'), (err) => err.code === 'invite_limit' && err.fatal === true);
  assert.equal(mock.people.lim.connection, 'geen');
});

test('verstuurt een bericht met regeleinden en ziet dat er nog geen reactie is', async () => {
  await driver.inspectProfile(mock.profileUrl('vera'));
  assert.deepEqual(await driver.checkReply(), { replied: false });
  await driver.sendMessage('Hoi Vera,\n\nHeb je interesse?\nGroet', { dryRun: true });
  assert.equal(mock.people.vera.thread.length, 0);
  await driver.sendMessage('Hoi Vera,\n\nHeb je interesse?\nGroet');
  assert.deepEqual(mock.people.vera.thread, [{ from: 'me', text: 'Hoi Vera,\n\nHeb je interesse?\nGroet' }]);
  // Zelfde bericht nog een keer aanbieden (herhaalde poging) mag geen dubbel bericht opleveren.
  await driver.sendMessage('Hoi Vera,\n\nHeb je interesse?\nGroet');
  assert.equal(mock.people.vera.thread.length, 1);
  assert.deepEqual(await driver.checkReply(), { replied: false });
  await driver.cleanup();
  assert.equal(mock.people.vera.open, false, 'het gespreksvenster is weer gesloten');
});

test('herkent een reactie van de kandidaat en verwart gesprekken niet', async () => {
  mock.people.vera.open = true; // er staat nog een venster van iemand anders open
  await driver.inspectProfile(mock.profileUrl('rik'));
  assert.deepEqual(await driver.checkReply(), { replied: true, text: 'Ja, graag!' });
  assert.equal(mock.people.vera.open, false);
  await driver.cleanup();
});

test('leest kandidaten uit een zoekopdracht over meerdere pagina\'s', async () => {
  const found = await driver.collectSearch(`${mock.base}/search/results/people/?keywords=java`, { pages: 3 });
  assert.deepEqual(found, [
    { name: 'Sara de Vries', headline: 'Senior Java Developer bij Acme', location: 'Utrecht, Nederland', linkedin_url: `${mock.base}/in/sara-de-vries/` },
    { name: 'Tom Bakker', headline: 'Backend Engineer', location: 'Amsterdam', linkedin_url: `${mock.base}/in/tom-bakker/` },
    { name: 'Eva Smit', headline: 'DevOps Engineer bij Cloudly', location: 'Rotterdam', linkedin_url: `${mock.base}/in/eva-smit/` },
  ]);
});

test('merkt dat je niet bent ingelogd', async () => {
  mock.state.loggedIn = false;
  try {
    await assert.rejects(driver.inspectProfile(mock.profileUrl('jan')), (err) => err.code === 'login' && err.fatal === true);
    assert.deepEqual(await driver.openLogin(), { loggedIn: false });
  } finally {
    mock.state.loggedIn = true;
  }
  assert.deepEqual(await driver.openLogin(), { loggedIn: true });
});
