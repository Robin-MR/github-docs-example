import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIVE_STATUSES,
  STATUSES,
  addCandidate,
  addEvent,
  getCandidate,
  getSettings,
  listSequences,
  openDb,
  saveSequence,
  saveSettings,
  updateCandidate,
} from './db.js';
import { mapCsvRow, parseCsv } from './csv.js';
import { BrowserManager } from './linkedin/driver.js';
import { VARIABLES } from './templates.js';
import { Worker, budgets } from './worker.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Maakt van elke gangbare schrijfwijze één vaste profiel-URL; geeft null als het geen LinkedIn-profiel is. */
export function normalizeLinkedInUrl(input, { allowAnyHost = false } = {}) {
  let raw = String(input || '').trim();
  if (!raw) return null;
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const m = u.pathname.match(/^\/in\/([^/]+)/);
  if (!m) return null;
  if (/(^|\.)linkedin\.com$/i.test(u.hostname)) return `https://www.linkedin.com/in/${m[1]}/`;
  return allowAnyHost ? `${u.origin}/in/${m[1]}/` : null;
}

/** Woorden waarmee mensen in hun profiel aangeven dat ze beschikbaar zijn voor een opdracht. */
const AVAILABLE_TERMS = 'freelance OR freelancer OR zzp OR interim OR beschikbaar OR "open to work"';
/** LinkedIn-code voor de locatie Nederland in zoekopdrachten. */
const GEO_NETHERLANDS = '102890719';

/** Maakt de URL van een personen-zoekopdracht op LinkedIn uit de keuzes in het importvenster. */
export function buildSearchUrl(baseUrl, { keywords, available = false, netherlands = false, secondDegree = false }) {
  let kw = String(keywords || '').trim();
  if (available) kw = `(${kw}) AND (${AVAILABLE_TERMS})`;
  const u = new URL('/search/results/people/', baseUrl);
  u.searchParams.set('keywords', kw);
  if (netherlands) u.searchParams.set('geoUrn', JSON.stringify([GEO_NETHERLANDS]));
  if (secondDegree) u.searchParams.set('network', JSON.stringify(['S']));
  u.searchParams.set('origin', 'FACETED_SEARCH');
  return u.toString();
}

function companyFromHeadline(headline) {
  const m = String(headline || '').match(/\s(?:bij|at|@)\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

export function createApp({ db, browser, worker, allowAnyHost = false }) {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(express.static(path.join(root, 'public')));

  const norm = (url) => normalizeLinkedInUrl(url, { allowAnyHost });
  const ids = (list) => (Array.isArray(list) ? list.map(Number).filter(Number.isInteger) : []);

  app.get('/api/meta', (req, res) => {
    res.json({ statuses: STATUSES, variables: VARIABLES });
  });

  app.get('/api/state', (req, res) => {
    const settings = getSettings(db);
    const counts = Object.fromEntries(Object.keys(STATUSES).map((s) => [s, 0]));
    for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM candidates GROUP BY status').all()) {
      counts[row.status] = row.n;
    }
    const due = db
      .prepare(
        `SELECT COUNT(*) AS n FROM candidates WHERE status IN (${ACTIVE_STATUSES.map(() => '?').join(',')}) AND next_action_at <= ?`,
      )
      .get(...ACTIVE_STATUSES, new Date().toISOString()).n;
    const events = db
      .prepare(
        `SELECT e.*, c.name FROM events e LEFT JOIN candidates c ON c.id = e.candidate_id
          WHERE e.type != 'toegevoegd' ORDER BY e.id DESC LIMIT 40`,
      )
      .all();
    res.json({ worker: worker.status(), counts, due, today: budgets(db, settings), settings, events });
  });

  // ---------- kandidaten ----------

  app.get('/api/candidates', (req, res) => {
    const where = [];
    const params = [];
    if (req.query.status) {
      where.push('c.status = ?');
      params.push(String(req.query.status));
    }
    if (req.query.q) {
      where.push('(c.name LIKE ? OR c.headline LIKE ? OR c.company LIKE ? OR c.vacancy LIKE ?)');
      const q = `%${req.query.q}%`;
      params.push(q, q, q, q);
    }
    const rows = db
      .prepare(
        `SELECT c.*, s.name AS sequence_name,
                (SELECT COUNT(*) FROM sequence_steps st WHERE st.sequence_id = c.sequence_id) AS step_count
           FROM candidates c LEFT JOIN sequences s ON s.id = c.sequence_id
          ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY c.updated_at DESC LIMIT 1000`,
      )
      .all(...params);
    res.json(rows);
  });

  app.get('/api/candidates/:id', (req, res) => {
    const c = getCandidate(db, Number(req.params.id));
    if (!c) return res.status(404).json({ error: 'Kandidaat niet gevonden' });
    const events = db.prepare('SELECT * FROM events WHERE candidate_id = ? ORDER BY id DESC').all(c.id);
    res.json({ ...c, events });
  });

  app.post('/api/candidates', (req, res) => {
    const url = norm(req.body.linkedin_url);
    if (!url) return res.status(400).json({ error: 'Vul een geldige LinkedIn-profiel-URL in (linkedin.com/in/...)' });
    if (!String(req.body.name || '').trim()) return res.status(400).json({ error: 'Vul een naam in' });
    const result = addCandidate(db, { ...req.body, linkedin_url: url, source: 'Handmatig toegevoegd' });
    if (!result.created) return res.status(409).json({ error: 'Deze kandidaat staat al in het CRM' });
    res.json(result);
  });

  app.patch('/api/candidates/:id', (req, res) => {
    const id = Number(req.params.id);
    const c = getCandidate(db, id);
    if (!c) return res.status(404).json({ error: 'Kandidaat niet gevonden' });
    const patch = {};
    for (const f of ['name', 'first_name', 'headline', 'company', 'location', 'email', 'vacancy', 'notes']) {
      if (f in req.body) patch[f] = String(req.body[f] ?? '').trim() || null;
    }
    if ('name' in patch && !patch.name) return res.status(400).json({ error: 'Naam mag niet leeg zijn' });
    if ('status' in req.body && req.body.status !== c.status) {
      const status = String(req.body.status);
      if (!(status in STATUSES)) return res.status(400).json({ error: 'Onbekende status' });
      if (ACTIVE_STATUSES.includes(status)) {
        return res.status(400).json({ error: 'Gebruik "In reeks zetten" om een kandidaat te (her)starten' });
      }
      // Handmatige statuswijziging haalt de kandidaat altijd uit de automatische reeks.
      Object.assign(patch, { status, next_action_at: null, error: null, fail_count: 0 });
      addEvent(db, id, 'status', `Handmatig gewijzigd naar "${STATUSES[status]}"`);
    }
    updateCandidate(db, id, patch);
    res.json(getCandidate(db, id));
  });

  app.delete('/api/candidates/:id', (req, res) => {
    db.prepare('DELETE FROM candidates WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/candidates/enroll', (req, res) => {
    const sequenceId = Number(req.body.sequence_id);
    const seq = listSequences(db).find((s) => s.id === sequenceId);
    if (!seq) return res.status(400).json({ error: 'Kies een reeks' });
    if (!seq.steps.length) return res.status(400).json({ error: 'Deze reeks heeft nog geen stappen' });
    const now = new Date();
    let enrolled = 0;
    const skipped = [];
    for (const id of ids(req.body.ids)) {
      const c = getCandidate(db, id);
      if (!c) continue;
      if (c.status === 'niet_benaderen') {
        skipped.push(`${c.name}: staat op "Niet benaderen"`);
        continue;
      }
      if (ACTIVE_STATUSES.includes(c.status)) {
        skipped.push(`${c.name}: zit al in een reeks`);
        continue;
      }
      updateCandidate(
        db,
        id,
        {
          status: 'in_reeks',
          sequence_id: sequenceId,
          step_index: 0,
          next_action_at: now.toISOString(),
          error: null,
          fail_count: 0,
        },
        now,
      );
      addEvent(db, id, 'ingeschreven', `Reeks: ${seq.name}`, now);
      enrolled += 1;
    }
    res.json({ enrolled, skipped });
  });

  app.post('/api/candidates/unenroll', (req, res) => {
    let n = 0;
    for (const id of ids(req.body.ids)) {
      const c = getCandidate(db, id);
      if (!c || !ACTIVE_STATUSES.includes(c.status)) continue;
      updateCandidate(db, id, { status: 'nieuw', next_action_at: null, error: null });
      addEvent(db, id, 'status', 'Uit de reeks gehaald');
      n += 1;
    }
    res.json({ unenrolled: n });
  });

  app.post('/api/candidates/import-csv', (req, res) => {
    const rows = parseCsv(req.body.csv).map(mapCsvRow);
    let created = 0;
    let duplicates = 0;
    let invalid = 0;
    for (const row of rows) {
      const url = norm(row.linkedin_url);
      if (!url || !row.name) {
        invalid += 1;
        continue;
      }
      const r = addCandidate(db, {
        ...row,
        linkedin_url: url,
        vacancy: row.vacancy || req.body.vacancy,
        company: row.company || companyFromHeadline(row.headline),
        source: 'CSV-import',
      });
      if (r.created) created += 1;
      else duplicates += 1;
    }
    res.json({ created, duplicates, invalid });
  });

  app.post('/api/search-import', async (req, res) => {
    const pages = Math.min(10, Math.max(1, Number(req.body.pages) || 1));
    const keywords = String(req.body.keywords || '').trim();
    let url = null;
    if (!keywords) {
      if (!String(req.body.url || '').trim()) {
        return res.status(400).json({ error: 'Vul zoekwoorden in, of plak de URL van een eigen LinkedIn-zoekopdracht' });
      }
      try {
        url = new URL(String(req.body.url).trim());
      } catch {
        return res.status(400).json({ error: 'Plak de volledige URL van je LinkedIn-zoekopdracht' });
      }
      if (!allowAnyHost && !/(^|\.)linkedin\.com$/i.test(url.hostname)) {
        return res.status(400).json({ error: 'Dit is geen LinkedIn-URL' });
      }
    }
    try {
      const found = await browser.run((driver) =>
        driver.collectSearch(
          url
            ? url.toString()
            : buildSearchUrl(driver.baseUrl, {
                keywords,
                available: Boolean(req.body.available),
                netherlands: Boolean(req.body.netherlands),
                secondDegree: Boolean(req.body.second_degree),
              }),
          { pages },
        ),
      );
      let created = 0;
      let duplicates = 0;
      for (const row of found) {
        const profileUrl = norm(row.linkedin_url);
        if (!profileUrl) continue;
        const r = addCandidate(db, {
          ...row,
          linkedin_url: profileUrl,
          company: companyFromHeadline(row.headline),
          vacancy: req.body.vacancy,
          source: 'LinkedIn-zoekopdracht',
        });
        if (r.created) created += 1;
        else duplicates += 1;
      }
      res.json({ found: found.length, created, duplicates });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---------- reeksen ----------

  app.get('/api/sequences', (req, res) => res.json(listSequences(db)));

  app.post('/api/sequences', (req, res) => {
    const name = String(req.body.name || '').trim();
    const steps = Array.isArray(req.body.steps) ? req.body.steps : [];
    if (!name) return res.status(400).json({ error: 'Geef de reeks een naam' });
    const id = saveSequence(db, { id: Number(req.body.id) || undefined, name, steps });
    res.json({ id });
  });

  app.delete('/api/sequences/:id', (req, res) => {
    const id = Number(req.params.id);
    const active = db
      .prepare(
        `SELECT COUNT(*) AS n FROM candidates WHERE sequence_id = ? AND status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`,
      )
      .get(id, ...ACTIVE_STATUSES).n;
    if (active) {
      return res.status(400).json({ error: `Er zitten nog ${active} kandidaten in deze reeks. Haal die er eerst uit.` });
    }
    db.prepare('DELETE FROM sequences WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  // ---------- instellingen en robot ----------

  app.put('/api/settings', (req, res) => res.json(saveSettings(db, req.body || {})));

  app.post('/api/worker/start', (req, res) => {
    worker.start();
    res.json(worker.status());
  });

  app.post('/api/worker/stop', async (req, res) => {
    await worker.stop();
    res.json(worker.status());
  });

  app.post('/api/worker/login', async (req, res) => {
    try {
      res.json(await browser.run((driver) => driver.openLogin()));
    } catch (err) {
      res.status(500).json({ error: `Kon de browser niet openen: ${err.message}` });
    }
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Niet gevonden' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    res.status(500).json({ error: err.message });
  });
  return app;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dataDir = process.env.DATA_DIR || path.join(root, 'data');
  const db = openDb(path.join(dataDir, 'crm.sqlite'));
  const browser = new BrowserManager({
    profileDir: path.join(dataDir, 'browser-profile'),
    headless: process.env.HEADLESS === '1',
    executablePath: process.env.BROWSER_PATH || undefined,
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    args: process.env.BROWSER_ARGS ? process.env.BROWSER_ARGS.split(' ') : [],
    baseUrl: process.env.LINKEDIN_BASE_URL || undefined,
  });
  const worker = new Worker({ db, browser });
  const app = createApp({ db, browser, worker, allowAnyHost: process.env.ALLOW_ANY_HOST === '1' });
  const port = Number(process.env.PORT) || 3210;
  // Alleen bereikbaar vanaf deze computer: er zit geen inlog op de app.
  const server = app.listen(port, '127.0.0.1', () => {
    console.log(`Recruit CRM draait op http://localhost:${port}`);
  });
  const shutdown = async () => {
    await worker.stop();
    await browser.close().catch(() => {});
    server.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
