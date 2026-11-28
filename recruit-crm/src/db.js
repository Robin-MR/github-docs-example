import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const STATUSES = {
  nieuw: 'Nieuw',
  in_reeks: 'In reeks',
  wacht_op_reactie: 'Wacht op reactie',
  gereageerd: 'Gereageerd',
  gesprek: 'Gesprek',
  geplaatst: 'Geplaatst',
  afgewezen: 'Afgewezen',
  geen_reactie: 'Geen reactie',
  aandacht: 'Aandacht nodig',
  niet_benaderen: 'Niet benaderen',
};

/** Statussen waarin de robot nog iets met de kandidaat doet. */
export const ACTIVE_STATUSES = ['in_reeks', 'wacht_op_reactie'];

export const DEFAULT_SETTINGS = {
  dry_run: true,
  sender_name: '',
  max_invites_per_day: 15,
  max_invites_per_week: 80,
  max_messages_per_day: 30,
  max_visits_per_day: 100,
  work_days: [1, 2, 3, 4, 5],
  work_start: '09:00',
  work_end: '17:30',
  min_delay_sec: 45,
  max_delay_sec: 120,
  invite_note_max: 300,
  invite_wait_days: 21,
  reply_wait_days: 14,
  recheck_days: 1,
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sequences (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sequence_steps (
  id INTEGER PRIMARY KEY,
  sequence_id INTEGER NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('connect', 'message')),
  delay_days REAL NOT NULL DEFAULT 0,
  template TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS candidates (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  first_name TEXT,
  headline TEXT,
  company TEXT,
  location TEXT,
  linkedin_url TEXT NOT NULL UNIQUE,
  email TEXT,
  vacancy TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'nieuw',
  connection TEXT NOT NULL DEFAULT 'onbekend',
  sequence_id INTEGER REFERENCES sequences(id) ON DELETE SET NULL,
  step_index INTEGER NOT NULL DEFAULT 0,
  next_action_at TEXT,
  last_outbound_at TEXT,
  invited_at TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_candidates_due ON candidates(status, next_action_at);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  candidate_id INTEGER REFERENCES candidates(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_type_time ON events(type, created_at);
CREATE TABLE IF NOT EXISTS counters (
  day TEXT NOT NULL,
  key TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key)
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  seed(db);
  return db;
}

function seed(db) {
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM sequences').get();
  if (n > 0) return;
  saveSequence(db, {
    name: 'Standaard: uitnodiging + 2 opvolgberichten',
    steps: [
      {
        type: 'connect',
        delay_days: 0,
        template:
          'Hoi {{voornaam}}, ik kwam je profiel tegen en denk dat je goed past bij een vacature voor {{vacature}}. Zullen we connecten?',
      },
      {
        type: 'message',
        delay_days: 1,
        template:
          'Hoi {{voornaam}}, dank voor het connecten!\n\nIk ben op zoek naar iemand voor de functie {{vacature}} en jouw achtergrond sprak me aan. Sta je open voor een korte kennismaking?\n\nGroet, {{mijn_naam}}',
      },
      {
        type: 'message',
        delay_days: 5,
        template:
          'Hoi {{voornaam}}, ik wilde nog even terugkomen op mijn vorige bericht over {{vacature}}. Geen interesse is ook prima, dan hoor ik dat graag.\n\nGroet, {{mijn_naam}}',
      },
    ],
  });
}

// ---------- settings ----------

export function getSettings(db) {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    if (row.key in DEFAULT_SETTINGS) {
      try {
        out[row.key] = JSON.parse(row.value);
      } catch {
        /* ongeldige waarde: standaard gebruiken */
      }
    }
  }
  return out;
}

export function saveSettings(db, patch) {
  const stmt = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    const def = DEFAULT_SETTINGS[key];
    let v = value;
    if (typeof def === 'number') {
      v = Number(value);
      if (!Number.isFinite(v) || v < 0) continue;
    } else if (typeof def === 'boolean') {
      v = Boolean(value);
    } else if (Array.isArray(def)) {
      if (!Array.isArray(value)) continue;
      v = value.map(Number).filter((d) => d >= 0 && d <= 6);
    } else {
      v = String(value ?? '');
      if (/^work_(start|end)$/.test(key) && !/^\d{2}:\d{2}$/.test(v)) continue;
    }
    stmt.run(key, JSON.stringify(v));
  }
  return getSettings(db);
}

// ---------- sequences ----------

export function listSequences(db) {
  const seqs = db.prepare('SELECT * FROM sequences ORDER BY id').all();
  const steps = db.prepare('SELECT * FROM sequence_steps ORDER BY sequence_id, position').all();
  return seqs.map((s) => ({ ...s, steps: steps.filter((st) => st.sequence_id === s.id) }));
}

export function getSteps(db, sequenceId) {
  return db
    .prepare('SELECT * FROM sequence_steps WHERE sequence_id = ? ORDER BY position')
    .all(sequenceId);
}

export function saveSequence(db, { id, name, steps }) {
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    if (id) {
      db.prepare('UPDATE sequences SET name = ? WHERE id = ?').run(name, id);
      db.prepare('DELETE FROM sequence_steps WHERE sequence_id = ?').run(id);
    } else {
      id = Number(
        db.prepare('INSERT INTO sequences (name, created_at) VALUES (?, ?)').run(name, now)
          .lastInsertRowid,
      );
    }
    const ins = db.prepare(
      'INSERT INTO sequence_steps (sequence_id, position, type, delay_days, template) VALUES (?, ?, ?, ?, ?)',
    );
    steps.forEach((st, i) => {
      const type = st.type === 'connect' ? 'connect' : 'message';
      const delay = Math.max(0, Number(st.delay_days) || 0);
      ins.run(id, i, type, delay, String(st.template ?? ''));
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return id;
}

// ---------- candidates ----------

const CANDIDATE_FIELDS = [
  'name',
  'first_name',
  'headline',
  'company',
  'location',
  'linkedin_url',
  'email',
  'vacancy',
  'notes',
];

export function firstNameOf(name) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}

/** Voegt een kandidaat toe. Geeft { id, created } terug; bestaande URL's worden overgeslagen. */
export function addCandidate(db, data, now = new Date()) {
  const existing = db.prepare('SELECT id FROM candidates WHERE linkedin_url = ?').get(data.linkedin_url);
  if (existing) return { id: existing.id, created: false };
  const iso = now.toISOString();
  const row = {};
  for (const f of CANDIDATE_FIELDS) row[f] = data[f] ? String(data[f]).trim() : null;
  if (!row.first_name) row.first_name = firstNameOf(row.name);
  const info = db
    .prepare(
      `INSERT INTO candidates (name, first_name, headline, company, location, linkedin_url, email, vacancy, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.name,
      row.first_name,
      row.headline,
      row.company,
      row.location,
      row.linkedin_url,
      row.email,
      row.vacancy,
      row.notes,
      iso,
      iso,
    );
  const id = Number(info.lastInsertRowid);
  addEvent(db, id, 'toegevoegd', data.source || null, now);
  return { id, created: true };
}

export function getCandidate(db, id) {
  return db.prepare('SELECT * FROM candidates WHERE id = ?').get(id);
}

export function updateCandidate(db, id, patch, now = new Date()) {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  const sets = keys.map((k) => `${k} = ?`).join(', ');
  db.prepare(`UPDATE candidates SET ${sets}, updated_at = ? WHERE id = ?`).run(
    ...keys.map((k) => patch[k]),
    now.toISOString(),
    id,
  );
}

export function addEvent(db, candidateId, type, detail = null, now = new Date()) {
  db.prepare('INSERT INTO events (candidate_id, type, detail, created_at) VALUES (?, ?, ?, ?)').run(
    candidateId,
    type,
    detail,
    now.toISOString(),
  );
}

export function countEventsSince(db, type, since) {
  return db
    .prepare('SELECT COUNT(*) AS n FROM events WHERE type = ? AND created_at >= ?')
    .get(type, since.toISOString()).n;
}

// ---------- counters ----------

export function localDay(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export function bumpCounter(db, key, now = new Date()) {
  db.prepare(
    'INSERT INTO counters (day, key, n) VALUES (?, ?, 1) ON CONFLICT(day, key) DO UPDATE SET n = n + 1',
  ).run(localDay(now), key);
}

export function getCounter(db, key, now = new Date()) {
  return db.prepare('SELECT n FROM counters WHERE day = ? AND key = ?').get(localDay(now), key)?.n ?? 0;
}
