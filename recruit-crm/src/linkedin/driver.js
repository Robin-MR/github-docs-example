import { chromium } from 'playwright-core';
import { CSS, SESSION_PATHS, TEXT } from './selectors.js';

export class LinkedInError extends Error {
  constructor(code, message, { fatal = false } = {}) {
    super(message);
    this.name = 'LinkedInError';
    this.code = code;
    this.fatal = fatal;
  }
}

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

async function firstVisible(locator, max = 10) {
  const n = Math.min(await locator.count(), max);
  for (let i = 0; i < n; i += 1) {
    const item = locator.nth(i);
    if (await item.isVisible()) return item;
  }
  return null;
}

/** Bestuurt één Chrome-venster met een eigen profielmap waarin je LinkedIn-sessie bewaard blijft. */
export class LinkedInDriver {
  constructor({
    profileDir,
    headless = false,
    executablePath,
    channel = 'chrome',
    args = [],
    baseUrl = 'https://www.linkedin.com',
    timeout = 15000,
  }) {
    this.options = { profileDir, headless, executablePath, channel, args, timeout };
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.closed = true;
    this.current = null;
  }

  async open() {
    const { profileDir, headless, executablePath, channel, args, timeout } = this.options;
    this.context = await chromium.launchPersistentContext(profileDir, {
      headless,
      args,
      viewport: headless ? { width: 1280, height: 900 } : null,
      ...(executablePath ? { executablePath } : { channel }),
    });
    this.context.setDefaultTimeout(timeout);
    this.closed = false;
    this.context.on('close', () => {
      this.closed = true;
    });
    this.page = this.context.pages()[0] ?? (await this.context.newPage());
  }

  async close() {
    if (!this.closed) await this.context.close().catch(() => {});
    this.closed = true;
  }

  async ensurePage() {
    if (!this.page || this.page.isClosed()) this.page = await this.context.newPage();
    return this.page;
  }

  // ---------- sessie ----------

  sessionProblem() {
    let pathname = '';
    try {
      pathname = new URL(this.page.url()).pathname;
    } catch {
      return null;
    }
    if (SESSION_PATHS.checkpoint.test(pathname)) return 'checkpoint';
    if (SESSION_PATHS.login.test(pathname)) return 'login';
    return null;
  }

  async checkSession() {
    let problem = this.sessionProblem();
    if (!problem && (await this.page.locator(CSS.loggedOut).count())) problem = 'login';
    if (problem === 'checkpoint') {
      throw new LinkedInError(
        'checkpoint',
        'LinkedIn vraagt om een extra controle. Los die zelf op in het browservenster en start de robot daarna opnieuw.',
        { fatal: true },
      );
    }
    if (problem === 'login') {
      throw new LinkedInError(
        'login',
        'Je bent niet ingelogd bij LinkedIn. Klik op "LinkedIn openen", log in en start de robot opnieuw.',
        { fatal: true },
      );
    }
  }

  async goto(url) {
    await this.ensurePage();
    await this.page.goto(url, { waitUntil: 'domcontentloaded' });
    await this.checkSession();
  }

  /** Opent LinkedIn zodat je zelf kunt inloggen; de sessie blijft in de profielmap bewaard. */
  async openLogin() {
    await this.ensurePage();
    await this.page.goto(`${this.baseUrl}/feed/`, { waitUntil: 'domcontentloaded' });
    await this.page.bringToFront().catch(() => {});
    return { loggedIn: !this.sessionProblem() };
  }

  // ---------- profiel ----------

  need() {
    if (!this.current) throw new Error('Eerst inspectProfile() aanroepen');
    return this.current;
  }

  async inspectProfile(url) {
    await this.goto(url);
    const card = this.page.locator(CSS.topCard).first();
    await card.waitFor({ state: 'visible' });
    const name = clean((await card.locator('h1').first().innerText()).split('\n')[0]);
    if (!name) throw new LinkedInError('no_name', 'Kon de naam op het profiel niet lezen');
    this.current = { url, name, firstName: name.split(' ')[0], card, thread: null };
    // De actieknoppen komen soms iets later dan de naam.
    await card.getByRole('button').first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    const headlineEl = card.locator(CSS.headline).first();
    const headline = (await headlineEl.count()) ? clean(await headlineEl.innerText()) : '';
    return { name, headline, connection: await this.detectConnection(card) };
  }

  pendingLocator(card) {
    return card
      .getByRole('button', { name: TEXT.pending, includeHidden: true })
      .or(card.getByRole('menuitem', { name: TEXT.pending, includeHidden: true }));
  }

  async detectConnection(card) {
    if (await this.pendingLocator(card).count()) return 'uitgenodigd';
    const badge = card.locator(CSS.distance).first();
    const first = (await badge.count())
      ? TEXT.firstDegreeBadge.test(await badge.innerText())
      : TEXT.firstDegreeText.test(await card.innerText());
    return first ? 'verbonden' : 'geen';
  }

  async findConnect() {
    const { card } = this.need();
    const inCard = card
      .getByRole('button', { name: TEXT.connect })
      .or(card.getByRole('menuitem', { name: TEXT.connect }));
    let btn = await firstVisible(inCard);
    if (btn) return btn;
    // Bij sommige profielen zit "Connectie maken" onder de knop "Meer".
    const more = await firstVisible(card.getByRole('button', { name: TEXT.more }));
    if (!more) return null;
    await more.click();
    await inCard.first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
    btn = await firstVisible(inCard);
    return btn;
  }

  async dismissDialog() {
    const dialog = this.page.locator(CSS.dialog).last();
    if (!(await dialog.count())) return;
    const btn = await firstVisible(dialog.getByRole('button', { name: TEXT.dismiss }));
    if (btn) await btn.click().catch(() => {});
    else await this.page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }

  async sendInvite(note, { dryRun = false } = {}) {
    const { card, name, firstName } = this.need();
    const btn = await this.findConnect();
    if (!btn) throw new LinkedInError('no_connect', `Knop "Connectie maken" niet gevonden op het profiel van ${name}`);
    // De zijbalk bevat ook connectieknoppen van andere mensen; nooit de verkeerde uitnodigen.
    const label = (await btn.getAttribute('aria-label')) || '';
    if (label && !label.toLowerCase().includes(firstName.toLowerCase())) {
      throw new LinkedInError('wrong_target', `De gevonden connectieknop hoort niet bij ${name} ("${label}")`);
    }
    await btn.click();

    const dialog = this.page.locator(CSS.dialog).last();
    await dialog.waitFor({ state: 'visible' });
    await this.throwIfInviteLimit(dialog);

    if (note) {
      const add = await firstVisible(dialog.getByRole('button', { name: TEXT.addNote }));
      if (add) await add.click();
      const field = dialog.locator('textarea').first();
      try {
        await field.waitFor({ state: 'visible', timeout: 5000 });
      } catch {
        await this.dismissDialog();
        throw new LinkedInError(
          'no_note_field',
          'Kon geen notitie aan de uitnodiging toevoegen (mogelijk is de maandlimiet voor notities van je LinkedIn-account bereikt)',
        );
      }
      await field.fill(note);
    }

    if (dryRun) {
      await this.dismissDialog();
      return;
    }

    const sendLocator = note
      ? dialog.getByRole('button', { name: TEXT.send })
      : dialog.getByRole('button', { name: TEXT.sendWithoutNote }).or(dialog.getByRole('button', { name: TEXT.send }));
    const send = await firstVisible(sendLocator);
    if (!send) {
      await this.dismissDialog();
      throw new LinkedInError('no_send', 'Verzendknop van de uitnodiging niet gevonden');
    }
    await send.click();
    await dialog.waitFor({ state: 'hidden' }).catch(() => {});
    const after = this.page.locator(CSS.dialog).last();
    if (await after.isVisible().catch(() => false)) await this.throwIfInviteLimit(after);

    // Pas als "In behandeling" verschijnt weten we zeker dat de uitnodiging de deur uit is.
    try {
      await this.pendingLocator(card).first().waitFor({ state: 'attached', timeout: 8000 });
    } catch {
      throw new LinkedInError('unverified', `De uitnodiging aan ${name} is niet bevestigd op de pagina`);
    }
  }

  async throwIfInviteLimit(dialog) {
    const text = await dialog.innerText().catch(() => '');
    if (TEXT.inviteLimit.test(text)) {
      await this.dismissDialog();
      throw new LinkedInError(
        'invite_limit',
        'LinkedIn meldt dat je limiet voor uitnodigingen is bereikt. De robot is gestopt; probeer het later deze week opnieuw.',
        { fatal: true },
      );
    }
  }

  // ---------- berichten ----------

  async closeBubbles() {
    if (!this.page || this.page.isClosed()) return;
    const closers = this.page.locator(CSS.bubble).getByRole('button', { name: TEXT.closeBubble });
    for (let i = 0; i < 6; i += 1) {
      const btn = await firstVisible(closers);
      if (!btn) break;
      await btn.click({ timeout: 2000 }).catch(() => {});
      await this.page.waitForTimeout(250);
    }
  }

  /** Opent het gesprek met de kandidaat van het huidige profiel en controleert dat het de juiste persoon is. */
  async openThread() {
    const cur = this.need();
    if (cur.thread) return cur.thread;
    await this.closeBubbles();
    const btn = await firstVisible(
      cur.card.getByRole('button', { name: TEXT.message }).or(cur.card.getByRole('link', { name: TEXT.message })),
    );
    if (!btn) throw new LinkedInError('no_message_button', `Knop "Bericht" niet gevonden op het profiel van ${cur.name}`);
    await btn.click();
    await this.page.locator(CSS.messageEditor).last().waitFor({ state: 'visible' });
    await this.checkSession();

    let scope = null;
    for (const needle of [cur.name, cur.firstName]) {
      const named = this.page.locator(CSS.bubble).filter({ hasText: needle });
      if (await named.count()) {
        scope = named.last();
        break;
      }
    }
    if (!scope && /^\/messaging\//.test(new URL(this.page.url()).pathname)) {
      const main = this.page.locator('main').first();
      if ((await main.innerText()).includes(cur.firstName)) scope = main;
    }
    if (!scope) throw new LinkedInError('wrong_thread', `Kon het gesprek met ${cur.name} niet eenduidig vinden`);
    cur.thread = scope;
    return scope;
  }

  async lastMessage(scope) {
    const items = scope.locator(CSS.messageItem);
    await items.first().waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
    const n = await items.count();
    if (!n) return null;
    const last = items.nth(n - 1);
    const classes = ((await last.getAttribute('class')) || '').split(/\s+/);
    const body = last.locator(CSS.messageBody).first();
    const text = clean((await body.count()) ? await body.innerText() : await last.innerText());
    let fromThem = classes.includes(CSS.messageItemOtherClass);
    if (!fromThem) {
      // Tweede aanwijzing: de naam boven de laatste groep berichten.
      const senders = scope.locator(CSS.messageSender);
      const count = await senders.count();
      if (count) {
        const sender = clean(await senders.nth(count - 1).innerText());
        fromThem = sender.toLowerCase().includes(this.need().firstName.toLowerCase());
      }
    }
    return { fromThem, text };
  }

  async checkReply() {
    const scope = await this.openThread();
    const last = await this.lastMessage(scope);
    return last?.fromThem ? { replied: true, text: last.text } : { replied: false };
  }

  async sendMessage(text, { dryRun = false } = {}) {
    const { name } = this.need();
    const scope = await this.openThread();
    // Staat dit bericht er al als laatste (bijvoorbeeld na een eerdere, onbevestigde poging)? Dan niet dubbel sturen.
    const last = await this.lastMessage(scope);
    if (last && !last.fromThem && last.text === clean(text)) return;

    const editor = scope.locator(CSS.messageEditor).last();
    const clear = async () => {
      await editor.click();
      await this.page.keyboard.press('ControlOrMeta+A');
      await this.page.keyboard.press('Delete');
    };
    await clear();
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (i) await this.page.keyboard.press('Shift+Enter');
      if (lines[i]) await this.page.keyboard.insertText(lines[i]);
    }
    if (dryRun) {
      await clear();
      return;
    }

    const send = scope.locator(CSS.messageSend).first();
    await send.waitFor({ state: 'visible' });
    for (let i = 0; i < 20 && !(await send.isEnabled()); i += 1) await this.page.waitForTimeout(250);
    await send.click();
    for (let i = 0; i < 40; i += 1) {
      if (!clean(await editor.innerText())) return;
      await this.page.waitForTimeout(250);
    }
    throw new LinkedInError('unverified', `Het bericht aan ${name} lijkt niet verstuurd`);
  }

  async cleanup() {
    this.current = null;
    await this.closeBubbles();
  }

  // ---------- kandidaten zoeken ----------

  /**
   * Leest profielen uit een LinkedIn-zoekopdracht (de URL uit je adresbalk nadat je zelf hebt gefilterd).
   * Geeft [{ name, headline, location, linkedin_url }] terug.
   */
  async collectSearch(url, { pages = 1 } = {}) {
    const found = new Map();
    for (let p = 1; p <= pages; p += 1) {
      const u = new URL(url);
      u.searchParams.set('page', String(p));
      await this.goto(u.toString());
      await this.page.locator('main a[href*="/in/"]').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
      await this.page.mouse.wheel(0, 4000);
      await this.page.waitForTimeout(800);
      const rows = await this.page.evaluate(extractSearchResults);
      if (!rows.length) break;
      for (const row of rows) if (!found.has(row.linkedin_url)) found.set(row.linkedin_url, row);
      if (p < pages) await this.page.waitForTimeout(3000 + Math.random() * 4000);
    }
    return [...found.values()];
  }
}

/** Draait in de pagina. */
function extractSearchResults() {
  const tidy = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const skipLine = /^(connect|connectie maken|message|bericht|follow|volgen|pending|in behandeling)$|^[•·]|\b(1st|2nd|3rd|1e|2e|3e)\b.*(degree|graad|connectie)?$|mutual connection|gemeenschappelijke connectie|^(view|bekijk) /i;
  const out = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('main a[href*="/in/"]')) {
    const li = a.closest('li') || a.parentElement;
    if (!li || seen.has(li)) continue;
    const m = a.href.match(/^(https?:\/\/[^/]+)\/in\/([^/?#]+)/);
    if (!m) continue;
    const nameEl = a.querySelector('span[aria-hidden="true"]') || a;
    const name = tidy(nameEl.textContent);
    if (!name || /^linkedin(-lid| member)$/i.test(name)) continue;
    seen.add(li);
    const lines = (li.innerText || '')
      .split('\n')
      .map(tidy)
      .filter((l) => l && l !== name && !l.startsWith(name) && !skipLine.test(l));
    out.push({
      name,
      headline: lines[0] || '',
      location: lines[1] || '',
      linkedin_url: `${m[1]}/in/${m[2]}/`,
    });
  }
  return out;
}

/** Zorgt dat er hooguit één actie tegelijk in de browser loopt en start de browser pas als hij nodig is. */
export class BrowserManager {
  constructor(options) {
    this.options = options;
    this.driver = null;
    this.queue = Promise.resolve();
  }

  run(fn) {
    const result = this.queue.then(async () => {
      if (!this.driver || this.driver.closed) {
        this.driver = new LinkedInDriver(this.options);
        await this.driver.open();
      }
      return fn(this.driver);
    });
    this.queue = result.catch(() => {});
    return result;
  }

  async close() {
    await this.queue;
    await this.driver?.close();
  }
}
