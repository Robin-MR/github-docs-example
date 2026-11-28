import {
  ACTIVE_STATUSES,
  addEvent,
  bumpCounter,
  countEventsSince,
  getCandidate,
  getCounter,
  getSettings,
  updateCandidate,
} from './db.js';
import { processCandidate } from './engine.js';

const DAY = 24 * 60 * 60 * 1000;
const pad = (n) => String(n).padStart(2, '0');

export function withinWorkHours(now, s) {
  if (!s.work_days.includes(now.getDay())) return false;
  const hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  return hm >= s.work_start && hm < s.work_end;
}

/** Eerstvolgende start van een werkdag ná `now`. */
export function nextWindowStart(now, s) {
  const [h, m] = s.work_start.split(':').map(Number);
  for (let i = 0; i <= 7; i += 1) {
    const d = new Date(now);
    d.setDate(d.getDate() + i);
    d.setHours(h, m, 0, 0);
    if (d > now && s.work_days.includes(d.getDay())) return d;
  }
  return new Date(now.getTime() + DAY);
}

/** Wat er vandaag al is gedaan en hoeveel er nog mag. */
export function budgets(db, s, now = new Date()) {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const invitesToday = countEventsSince(db, 'uitnodiging_verstuurd', dayStart);
  const invitesWeek = countEventsSince(db, 'uitnodiging_verstuurd', new Date(now.getTime() - 7 * DAY));
  const messagesToday = countEventsSince(db, 'bericht_verstuurd', dayStart);
  const visitsToday = getCounter(db, 'visits', now);
  return {
    invitesToday,
    invitesWeek,
    messagesToday,
    visitsToday,
    invites: Math.max(0, Math.min(s.max_invites_per_day - invitesToday, s.max_invites_per_week - invitesWeek)),
    messages: Math.max(0, s.max_messages_per_day - messagesToday),
    visits: Math.max(0, s.max_visits_per_day - visitsToday),
  };
}

function abortableSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

export class Worker {
  /**
   * @param browser object met run(fn): voert fn(driver) uit, één tegelijk.
   */
  constructor({ db, browser, clock = () => new Date(), sleep = abortableSleep, random = Math.random }) {
    this.db = db;
    this.browser = browser;
    this.clock = clock;
    this.sleep = sleep;
    this.random = random;
    this.running = false;
    this.state = 'gestopt';
    this.message = 'De robot staat uit';
    this.drySeen = new Set();
    this.consecutiveErrors = 0;
  }

  status() {
    return { running: this.running, state: this.state, message: this.message };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.drySeen = new Set();
    this.consecutiveErrors = 0;
    this.abort = new AbortController();
    this.setState('wacht', 'Gestart');
    this.loopPromise = this.loop();
  }

  async stop(message = 'De robot staat uit') {
    if (this.running) this.halt(message);
    this.abort?.abort();
    await this.loopPromise?.catch(() => {});
  }

  /** Stopt de lus vanaf binnenuit (bijvoorbeeld bij een fout die aandacht nodig heeft). */
  halt(message) {
    this.running = false;
    this.state = 'gestopt';
    this.message = message;
  }

  setState(state, message) {
    if (!this.running) return;
    this.state = state;
    this.message = message;
  }

  async loop() {
    while (this.running) {
      let pauseSec = 60;
      try {
        pauseSec = await this.tick();
      } catch (err) {
        this.halt(`Onverwachte fout, robot gestopt: ${err.message}`);
      }
      if (!this.running) break;
      await this.sleep(pauseSec * 1000, this.abort.signal);
    }
  }

  /** Kiest de volgende kandidaat die aan de beurt is, rekening houdend met de daglimieten. */
  pick(now, budget, dryRun) {
    const marks = ACTIVE_STATUSES.map(() => '?').join(', ');
    const due = this.db
      .prepare(
        `SELECT c.*, st.type AS step_type
           FROM candidates c
           LEFT JOIN sequence_steps st ON st.sequence_id = c.sequence_id AND st.position = c.step_index
          WHERE c.status IN (${marks}) AND c.next_action_at IS NOT NULL AND c.next_action_at <= ?
          ORDER BY c.next_action_at
          LIMIT 200`,
      )
      .all(...ACTIVE_STATUSES, now.toISOString());
    let limited = 0;
    for (const c of due) {
      if (this.drySeen.has(c.id)) continue;
      if (!dryRun && c.status === 'in_reeks') {
        const needsInvite = c.step_type === 'connect' && c.connection !== 'verbonden' && c.connection !== 'uitgenodigd';
        if ((needsInvite && budget.invites <= 0) || (c.step_type === 'message' && budget.messages <= 0)) {
          limited += 1;
          continue;
        }
      }
      return { candidate: c, limited };
    }
    return { candidate: null, limited };
  }

  /** Eén ronde. Geeft het aantal seconden terug tot de volgende ronde. */
  async tick() {
    const now = this.clock();
    const s = getSettings(this.db);
    if (!withinWorkHours(now, s)) {
      const next = nextWindowStart(now, s);
      this.setState('wacht', `Buiten werktijden. Gaat verder op ${next.toLocaleString('nl-NL', { weekday: 'long', hour: '2-digit', minute: '2-digit' })}`);
      return 60;
    }
    const budget = budgets(this.db, s, now);
    if (budget.visits <= 0) {
      this.setState('wacht', 'Daglimiet voor profielbezoeken bereikt. Morgen verder.');
      return 300;
    }
    const { candidate, limited } = this.pick(now, budget, s.dry_run);
    if (!candidate) {
      this.setState(
        'wacht',
        limited
          ? `Daglimiet bereikt; ${limited} kandidaten wachten tot morgen`
          : s.dry_run && this.drySeen.size
            ? `Testronde klaar: ${this.drySeen.size} kandidaten bekeken, niets verstuurd`
            : 'Geen acties gepland op dit moment',
      );
      return 60;
    }

    this.setState('bezig', `Bezig met ${candidate.name}`);
    try {
      const result = await this.browser.run(async (driver) => {
        bumpCounter(this.db, 'visits', now);
        try {
          return await processCandidate({
            db: this.db,
            driver,
            candidate,
            settings: s,
            now,
            budget,
            limitRetryAt: nextWindowStart(now, s),
          });
        } finally {
          await driver.cleanup?.().catch(() => {});
        }
      });
      this.consecutiveErrors = 0;
      if (s.dry_run) this.drySeen.add(candidate.id);
      this.setState('wacht', `Klaar met ${candidate.name} (${OUTCOME_LABELS[result.outcome] ?? result.outcome})`);
    } catch (err) {
      this.handleError(candidate, err, s, now);
    }
    const span = Math.max(0, s.max_delay_sec - s.min_delay_sec);
    return s.min_delay_sec + this.random() * span;
  }

  handleError(candidate, err, s, now) {
    const message = err?.message || String(err);
    if (err?.fatal) {
      // Inloggen, controle door LinkedIn of een limiet aan LinkedIn-kant: niet blijven proberen.
      this.halt(message);
      return;
    }
    if (/Target (page, context or browser has been )?closed|browser has been closed/i.test(message)) {
      this.halt('Het browservenster is gesloten. Start de robot opnieuw.');
      return;
    }
    addEvent(this.db, candidate.id, 'fout', message.slice(0, 500), now);
    this.consecutiveErrors += 1;
    if (s.dry_run) {
      this.drySeen.add(candidate.id);
    } else {
      const fresh = getCandidate(this.db, candidate.id);
      const fails = (fresh?.fail_count ?? 0) + 1;
      if (fails >= 3) {
        updateCandidate(this.db, candidate.id, { status: 'aandacht', error: message, fail_count: fails, next_action_at: null }, now);
      } else {
        updateCandidate(
          this.db,
          candidate.id,
          { error: message, fail_count: fails, next_action_at: new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString() },
          now,
        );
      }
    }
    if (this.consecutiveErrors >= 3) {
      this.halt(
        `Drie fouten achter elkaar, robot gestopt. Mogelijk heeft LinkedIn de pagina aangepast. Laatste fout: ${message}`,
      );
    } else {
      this.setState('wacht', `Fout bij ${candidate.name}: ${message}`);
    }
  }
}

const OUTCOME_LABELS = {
  replied: 'reactie ontvangen',
  invited: 'uitnodiging verstuurd',
  messaged: 'bericht verstuurd',
  waiting: 'wacht op acceptatie',
  checked: 'nog geen reactie',
  no_reply: 'afgesloten zonder reactie',
  limit: 'daglimiet bereikt',
  attention: 'aandacht nodig',
  dry_run: 'testmodus, niets verstuurd',
};
