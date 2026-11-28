import { ACTIVE_STATUSES, addEvent, getSteps, updateCandidate } from './db.js';
import { render } from './templates.js';

const DAY = 24 * 60 * 60 * 1000;
const addDays = (date, days) => new Date(date.getTime() + days * DAY);

/**
 * Voert voor één kandidaat de eerstvolgende stap van de reeks uit.
 *
 * De driver moet deze methodes hebben (zie src/linkedin/driver.js):
 *   inspectProfile(url) -> { name, headline, connection: 'geen' | 'uitgenodigd' | 'verbonden' }
 *   checkReply()        -> { replied, text }
 *   sendInvite(note, { dryRun })
 *   sendMessage(text, { dryRun })
 *
 * Geeft { outcome } terug: replied | invited | messaged | waiting | checked |
 * no_reply | limit | attention | dry_run | skipped.
 */
export async function processCandidate({
  db,
  driver,
  candidate,
  settings,
  now = new Date(),
  budget = { invites: Infinity, messages: Infinity },
  limitRetryAt,
}) {
  let c = candidate;
  if (!ACTIVE_STATUSES.includes(c.status)) return { outcome: 'skipped' };

  const dryRun = Boolean(settings.dry_run);
  const iso = now.toISOString();
  const recheck = Math.max(0.25, Number(settings.recheck_days) || 1);
  const set = (patch) => {
    updateCandidate(db, c.id, patch, now);
    c = { ...c, ...patch };
  };
  const log = (type, detail) => addEvent(db, c.id, type, detail, now);
  const attention = (message) => {
    set({ status: 'aandacht', error: message, next_action_at: null });
    log('fout', message);
    return { outcome: 'attention', message };
  };
  const limit = () => {
    set({ next_action_at: (limitRetryAt ?? addDays(now, 0.5)).toISOString() });
    return { outcome: 'limit' };
  };

  // 1. Profiel bekijken en vastleggen wat we zien.
  const profile = await driver.inspectProfile(c.linkedin_url);
  const facts = {};
  if (profile.connection !== c.connection) {
    if (profile.connection === 'verbonden' && c.connection === 'uitgenodigd') {
      log('verbonden', 'Uitnodiging geaccepteerd');
    }
    facts.connection = profile.connection;
  }
  if (!c.headline && profile.headline) facts.headline = profile.headline;
  if (Object.keys(facts).length) set(facts);

  // 2. Heeft de kandidaat gereageerd? Dan stopt de reeks.
  if ((c.last_outbound_at || c.invited_at) && c.connection === 'verbonden') {
    const reply = await driver.checkReply();
    if (reply.replied) {
      set({ status: 'gereageerd', next_action_at: null, error: null, fail_count: 0 });
      log('reactie', (reply.text || '').slice(0, 1000) || null);
      return { outcome: 'replied' };
    }
  }

  // 3. Reeks is al klaar: alleen nog wachten op een reactie.
  if (c.status === 'wacht_op_reactie') {
    const since = new Date(c.last_outbound_at || c.invited_at || c.updated_at);
    if (now - since >= settings.reply_wait_days * DAY) {
      set({ status: 'geen_reactie', next_action_at: null });
      log('status', `Geen reactie binnen ${settings.reply_wait_days} dagen na het laatste bericht`);
      return { outcome: 'no_reply' };
    }
    set({ next_action_at: addDays(now, recheck).toISOString() });
    return { outcome: 'checked' };
  }

  // 4. Huidige stap bepalen. Uitnodigen is overbodig als er al een connectie of uitnodiging is.
  const steps = getSteps(db, c.sequence_id);
  let idx = c.step_index;
  while (steps[idx]?.type === 'connect' && c.connection !== 'geen') idx += 1;
  if (c.connection === 'uitgenodigd' && !c.invited_at) set({ invited_at: iso });
  if (idx !== c.step_index) set({ step_index: idx });

  const advance = (extra = {}) => {
    const nextIdx = idx + 1;
    const next = steps[nextIdx];
    const base = { ...extra, step_index: nextIdx, fail_count: 0, error: null };
    if (next) {
      set({ ...base, next_action_at: addDays(now, next.delay_days).toISOString() });
    } else {
      set({ ...base, status: 'wacht_op_reactie', next_action_at: addDays(now, recheck).toISOString() });
    }
  };

  const step = steps[idx];
  if (!step) {
    set({ status: 'wacht_op_reactie', next_action_at: addDays(now, recheck).toISOString() });
    return { outcome: 'checked' };
  }

  const rendered = render(step.template, c, settings);
  const templateProblem = () => {
    if (rendered.unknown.length) return `Onbekende variabele in het sjabloon: ${rendered.unknown.join(', ')}`;
    if (rendered.missing.length) {
      return `Niet verstuurd: voor dit bericht ontbreekt bij de kandidaat: ${rendered.missing.join(', ')}`;
    }
    return null;
  };

  // 5a. Uitnodiging (de kandidaat is hier nog geen connectie).
  if (step.type === 'connect') {
    const problem = templateProblem();
    if (problem) return attention(problem);
    const note = rendered.text;
    if (note.length > settings.invite_note_max) {
      return attention(
        `De notitie bij de uitnodiging is ${note.length} tekens; LinkedIn staat er maximaal ${settings.invite_note_max} toe`,
      );
    }
    if (!dryRun && budget.invites <= 0) return limit();
    await driver.sendInvite(note, { dryRun });
    if (dryRun) {
      log('test', `Testmodus, uitnodiging niet verstuurd: ${note || '(zonder notitie)'}`);
      return { outcome: 'dry_run' };
    }
    log('uitnodiging_verstuurd', note || '(zonder notitie)');
    advance({ connection: 'uitgenodigd', invited_at: iso, ...(note ? { last_outbound_at: iso } : {}) });
    return { outcome: 'invited' };
  }

  // 5b. Bericht: kan alleen naar een connectie.
  if (c.connection === 'uitgenodigd') {
    const invited = new Date(c.invited_at || iso);
    if (now - invited >= settings.invite_wait_days * DAY) {
      set({ status: 'geen_reactie', next_action_at: null });
      log('status', `Uitnodiging niet geaccepteerd binnen ${settings.invite_wait_days} dagen`);
      return { outcome: 'no_reply' };
    }
    set({ next_action_at: addDays(now, recheck).toISOString() });
    return { outcome: 'waiting' };
  }
  if (c.connection !== 'verbonden') {
    if (c.invited_at) {
      set({ status: 'geen_reactie', next_action_at: null });
      log('status', 'De uitnodiging is niet geaccepteerd of ingetrokken');
      return { outcome: 'no_reply' };
    }
    return attention(
      'Geen connectie met deze kandidaat. Zet in de reeks een stap "Uitnodiging" vóór het eerste bericht.',
    );
  }

  const problem = templateProblem();
  if (problem) return attention(problem);
  if (!rendered.text) return attention('Het bericht van deze stap is leeg');
  if (!dryRun && budget.messages <= 0) return limit();
  await driver.sendMessage(rendered.text, { dryRun });
  if (dryRun) {
    log('test', `Testmodus, bericht niet verstuurd: ${rendered.text}`);
    return { outcome: 'dry_run' };
  }
  log('bericht_verstuurd', rendered.text);
  advance({ last_outbound_at: iso });
  return { outcome: 'messaged' };
}
