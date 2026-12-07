// Alle tekst uit de database gaat via textContent de pagina in (functie h), nooit via innerHTML.

const view = document.getElementById('view');
let meta = { statuses: {}, variables: {} };
let pollTimer = null;

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = Boolean(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Fout ${res.status}`);
  return data;
}

function toast(message, isError = false) {
  const el = h('div', { class: isError ? 'error' : '' }, message);
  document.getElementById('toast').append(el);
  setTimeout(() => el.remove(), isError ? 8000 : 4000);
}

/** Voert een actie uit en toont een eventuele fout als melding. */
async function attempt(fn) {
  try {
    return await fn();
  } catch (err) {
    toast(err.message, true);
    return undefined;
  }
}

const fmtDate = (iso) =>
  iso
    ? new Date(iso).toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : '';

const STATUS_TONE = {
  nieuw: '',
  in_reeks: 'info',
  wacht_op_reactie: 'info',
  gereageerd: 'good',
  gesprek: 'good',
  geplaatst: 'good',
  afgewezen: '',
  geen_reactie: '',
  aandacht: 'bad',
  niet_benaderen: 'warn',
};
const EVENT_LABELS = {
  toegevoegd: 'Toegevoegd',
  ingeschreven: 'In reeks gezet',
  uitnodiging_verstuurd: 'Uitnodiging verstuurd',
  bericht_verstuurd: 'Bericht verstuurd',
  verbonden: 'Connectie geaccepteerd',
  reactie: 'Reactie ontvangen',
  status: 'Status',
  fout: 'Fout',
  test: 'Testmodus',
};
const CONNECTION_LABELS = { onbekend: 'Onbekend', geen: 'Geen connectie', uitgenodigd: 'Uitgenodigd', verbonden: 'Verbonden' };
const ACTIVE = ['in_reeks', 'wacht_op_reactie'];

const statusBadge = (status) => h('span', { class: `badge ${STATUS_TONE[status] || ''}` }, meta.statuses[status] || status);
const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);

function openDialog(...content) {
  const dlg = h('dialog', {}, ...content);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

// ---------- Dashboard ----------

async function dashboard() {
  const box = h('div');
  view.replaceChildren(h('h1', {}, 'Dashboard'), box);

  async function refresh() {
    const s = await api('GET', '/state');
    const w = s.worker;
    const act = (path, okMsg) => async () => {
      const r = await attempt(() => api('POST', path));
      if (r && okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
      refresh();
    };
    const limit = (label, done, max) => h('div', { class: 'stat' }, h('b', {}, `${done} / ${max}`), h('span', {}, label));

    const parts = [
      s.settings.dry_run
        ? h(
            'div',
            { class: 'banner' },
            'Testmodus staat aan: de robot bezoekt profielen en vult berichten in, maar verstuurt niets. Zet dit uit bij Instellingen zodra alles er goed uitziet.',
          )
        : null,
      h(
        'div',
        { class: 'card' },
        h(
          'div',
          { class: 'row spread' },
          h(
            'div',
            {},
            h('h2', {}, h('span', { class: `dot ${w.running ? 'on' : ''}` }), w.running ? 'Robot staat aan' : 'Robot staat uit'),
            h('div', { class: 'muted' }, w.message),
          ),
          h(
            'div',
            { class: 'row' },
            h(
              'button',
              { onclick: act('/worker/login', (r) => (r.loggedIn ? 'LinkedIn is geopend; je bent ingelogd.' : 'Log in bij LinkedIn in het geopende venster.')) },
              'LinkedIn openen',
            ),
            w.running
              ? h('button', { onclick: act('/worker/stop') }, 'Stoppen')
              : h('button', { class: 'primary', onclick: act('/worker/start') }, 'Starten'),
          ),
        ),
      ),
      h(
        'div',
        { class: 'grid' },
        h(
          'div',
          { class: 'card' },
          h('h2', {}, 'Vandaag'),
          h(
            'div',
            { class: 'stats' },
            limit('Uitnodigingen', s.today.invitesToday, s.settings.max_invites_per_day),
            limit('Berichten', s.today.messagesToday, s.settings.max_messages_per_day),
            limit('Profielbezoeken', s.today.visitsToday, s.settings.max_visits_per_day),
            h('div', { class: 'stat' }, h('b', {}, s.due), h('span', {}, 'Nu aan de beurt')),
          ),
          h('p', { class: 'muted small' }, `Uitnodigingen afgelopen 7 dagen: ${s.today.invitesWeek} / ${s.settings.max_invites_per_week}`),
        ),
        h(
          'div',
          { class: 'card' },
          h('h2', {}, 'Kandidaten per status'),
          h(
            'div',
            { class: 'stats' },
            Object.entries(meta.statuses).map(([key, label]) =>
              h('a', { class: 'stat', href: `#/kandidaten?status=${key}` }, h('b', {}, s.counts[key] ?? 0), h('span', {}, label)),
            ),
          ),
        ),
      ),
      h(
        'div',
        { class: 'card' },
        h('h2', {}, 'Laatste activiteit'),
        s.events.length
          ? h('ul', { class: 'feed' }, s.events.map(eventItem))
          : h('p', { class: 'muted' }, 'Nog geen activiteit. Voeg kandidaten toe en zet ze in een reeks.'),
      ),
    ];
    // replaceChildren zet null om in de tekst "null"; lege onderdelen dus eerst weglaten.
    box.replaceChildren(...parts.filter(Boolean));
  }
  await refresh();
  pollTimer = setInterval(() => refresh().catch(() => {}), 5000);
}

function eventItem(e) {
  return h(
    'li',
    {},
    h(
      'div',
      {},
      h('span', { class: `badge ${e.type === 'fout' ? 'bad' : e.type === 'reactie' ? 'good' : e.type === 'test' ? 'warn' : ''}` }, EVENT_LABELS[e.type] || e.type),
      ' ',
      e.name ? h('strong', {}, e.name) : null,
      ' ',
      h('span', { class: 'muted small' }, fmtDate(e.created_at)),
    ),
    e.detail ? h('div', { class: 'detail' }, e.detail) : null,
  );
}

// ---------- Kandidaten ----------

async function candidates(params) {
  const sequences = await api('GET', '/sequences');
  const state = { status: params.get('status') || '', q: '', selected: new Set() };
  const tableBox = h('div', { class: 'table-wrap' });
  const bulk = h('div', { class: 'row' });

  const statusSelect = h(
    'select',
    { 'aria-label': 'Filter op status', onchange: (e) => ((state.status = e.target.value), load()) },
    h('option', { value: '' }, 'Alle statussen'),
    Object.entries(meta.statuses).map(([k, v]) => h('option', { value: k, selected: k === state.status }, v)),
  );
  const search = h('input', {
    type: 'search',
    placeholder: 'Zoek op naam, functie, bedrijf, vacature',
    'aria-label': 'Zoeken',
    oninput: (e) => {
      state.q = e.target.value;
      clearTimeout(search.t);
      search.t = setTimeout(load, 250);
    },
  });
  const seqSelect = h('select', { 'aria-label': 'Reeks' }, sequences.map((s) => h('option', { value: s.id }, s.name)));

  async function load() {
    const qs = new URLSearchParams();
    if (state.status) qs.set('status', state.status);
    if (state.q) qs.set('q', state.q);
    const rows = await api('GET', `/candidates?${qs}`);
    const visible = new Set(rows.map((r) => r.id));
    for (const id of state.selected) if (!visible.has(id)) state.selected.delete(id);
    renderBulk();
    if (!rows.length) {
      tableBox.replaceChildren(h('p', { class: 'muted' }, 'Geen kandidaten gevonden. Voeg er een toe of importeer een lijst.'));
      return;
    }
    const toggleAll = h('input', {
      type: 'checkbox',
      'aria-label': 'Alles selecteren',
      checked: rows.every((r) => state.selected.has(r.id)),
      onchange: (e) => {
        rows.forEach((r) => (e.target.checked ? state.selected.add(r.id) : state.selected.delete(r.id)));
        load();
      },
    });
    tableBox.replaceChildren(
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, h('th', {}, toggleAll), ['Naam', 'Vacature', 'Status', 'Reeks', 'Volgende actie', ''].map((t) => h('th', {}, t)))),
        h(
          'tbody',
          {},
          rows.map((r) =>
            h(
              'tr',
              { class: 'clickable', onclick: () => candidateDialog(r.id, load) },
              h(
                'td',
                { onclick: (e) => e.stopPropagation() },
                h('input', {
                  type: 'checkbox',
                  'aria-label': `Selecteer ${r.name}`,
                  checked: state.selected.has(r.id),
                  onchange: (e) => {
                    if (e.target.checked) state.selected.add(r.id);
                    else state.selected.delete(r.id);
                    renderBulk();
                  },
                }),
              ),
              h('td', {}, h('strong', {}, r.name), h('div', { class: 'muted small' }, r.headline || '')),
              h('td', {}, r.vacancy || ''),
              h('td', {}, statusBadge(r.status), r.error ? h('div', { class: 'small', style: 'color:var(--bad)' }, r.error) : null),
              h(
                'td',
                { class: 'small' },
                ACTIVE.includes(r.status) && r.sequence_name
                  ? `${r.sequence_name} (stap ${Math.min(r.step_index + 1, r.step_count)} van ${r.step_count})`
                  : '',
              ),
              h('td', { class: 'small' }, ACTIVE.includes(r.status) ? fmtDate(r.next_action_at) : ''),
              h('td', { onclick: (e) => e.stopPropagation() }, h('a', { href: r.linkedin_url, target: '_blank', rel: 'noopener' }, 'LinkedIn')),
            ),
          ),
        ),
      ),
    );
  }

  function renderBulk() {
    const n = state.selected.size;
    const ids = () => [...state.selected];
    bulk.replaceChildren(
      h('span', { class: 'muted' }, n ? `${n} geselecteerd` : 'Selecteer kandidaten om ze in een reeks te zetten'),
      seqSelect,
      h(
        'button',
        {
          class: 'primary',
          disabled: !n || !sequences.length,
          onclick: async () => {
            const r = await attempt(() => api('POST', '/candidates/enroll', { ids: ids(), sequence_id: Number(seqSelect.value) }));
            if (!r) return;
            toast(`${r.enrolled} kandidaten in de reeks gezet${r.skipped.length ? `; overgeslagen: ${r.skipped.join(', ')}` : ''}`);
            state.selected.clear();
            load();
          },
        },
        'In reeks zetten',
      ),
      h(
        'button',
        {
          disabled: !n,
          onclick: async () => {
            const r = await attempt(() => api('POST', '/candidates/unenroll', { ids: ids() }));
            if (!r) return;
            toast(`${r.unenrolled} kandidaten uit de reeks gehaald`);
            state.selected.clear();
            load();
          },
        },
        'Uit reeks halen',
      ),
    );
  }

  view.replaceChildren(
    h(
      'div',
      { class: 'row spread' },
      h('h1', {}, 'Kandidaten'),
      h(
        'div',
        { class: 'row' },
        h('button', { onclick: () => importDialog(load) }, 'Importeren'),
        h('button', { class: 'primary', onclick: () => addDialog(load) }, 'Kandidaat toevoegen'),
      ),
    ),
    h('div', { class: 'card' }, h('div', { class: 'row' }, search, statusSelect)),
    h('div', { class: 'card' }, bulk),
    h('div', { class: 'card' }, tableBox),
  );
  await load();
}

function candidateFields(c = {}) {
  const inputs = {
    name: h('input', { value: c.name || '', required: true }),
    linkedin_url: h('input', { value: c.linkedin_url || '', placeholder: 'https://www.linkedin.com/in/...', disabled: Boolean(c.id) }),
    first_name: h('input', { value: c.first_name || '', placeholder: 'Wordt uit de naam gehaald als je dit leeg laat' }),
    vacancy: h('input', { value: c.vacancy || '' }),
    headline: h('input', { value: c.headline || '' }),
    company: h('input', { value: c.company || '' }),
    location: h('input', { value: c.location || '' }),
    email: h('input', { type: 'email', value: c.email || '' }),
    notes: h('textarea', { value: c.notes || '' }),
  };
  const node = h(
    'div',
    {},
    h(
      'div',
      { class: 'form-grid' },
      field('Naam', inputs.name),
      field('LinkedIn-profiel', inputs.linkedin_url),
      field('Voornaam (voor de aanhef)', inputs.first_name),
      field('Vacature', inputs.vacancy),
      field('Functie / kopregel', inputs.headline),
      field('Bedrijf', inputs.company),
      field('Locatie', inputs.location),
      field('E-mail', inputs.email),
    ),
    field('Notities', inputs.notes),
  );
  const values = () => Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]));
  return { node, values };
}

function addDialog(done) {
  const f = candidateFields();
  const dlg = openDialog(
    h('h2', {}, 'Kandidaat toevoegen'),
    f.node,
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          class: 'primary',
          onclick: async () => {
            if (await attempt(() => api('POST', '/candidates', f.values()))) {
              dlg.close();
              toast('Kandidaat toegevoegd');
              done();
            }
          },
        },
        'Toevoegen',
      ),
      h('button', { onclick: () => dlg.close() }, 'Annuleren'),
    ),
  );
}

async function candidateDialog(id, done) {
  const c = await attempt(() => api('GET', `/candidates/${id}`));
  if (!c) return;
  const f = candidateFields(c);
  const statusSel = h(
    'select',
    {},
    Object.entries(meta.statuses)
      .filter(([k]) => !ACTIVE.includes(k) || k === c.status)
      .map(([k, v]) => h('option', { value: k, selected: k === c.status }, v)),
  );
  const dlg = openDialog(
    h('div', { class: 'row spread' }, h('h2', {}, c.name), h('a', { href: c.linkedin_url, target: '_blank', rel: 'noopener' }, 'Open LinkedIn-profiel')),
    h('p', { class: 'muted small' }, `Connectie: ${CONNECTION_LABELS[c.connection] || c.connection}`, c.error ? ` · Laatste fout: ${c.error}` : ''),
    field('Status (een handmatige wijziging stopt de automatische reeks)', statusSel),
    f.node,
    h(
      'div',
      { class: 'row spread' },
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'primary',
            onclick: async () => {
              const { linkedin_url: _ignored, ...rest } = f.values();
              if (await attempt(() => api('PATCH', `/candidates/${id}`, { ...rest, status: statusSel.value }))) {
                dlg.close();
                toast('Opgeslagen');
                done();
              }
            },
          },
          'Opslaan',
        ),
        h('button', { onclick: () => dlg.close() }, 'Sluiten'),
      ),
      h(
        'button',
        {
          class: 'danger',
          onclick: async () => {
            if (!confirm(`${c.name} en de hele contacthistorie verwijderen?`)) return;
            if (await attempt(() => api('DELETE', `/candidates/${id}`))) {
              dlg.close();
              done();
            }
          },
        },
        'Verwijderen',
      ),
    ),
    h('h2', { style: 'margin-top:20px' }, 'Historie'),
    h('ul', { class: 'feed' }, c.events.map((e) => eventItem(e))),
  );
}

function importDialog(done) {
  const vacancy = h('input', { placeholder: 'Bijvoorbeeld: Senior Java Developer' });
  const keywords = h('input', { placeholder: 'Bijvoorbeeld: java developer' });
  const check = (label, checked) => {
    const input = h('input', { type: 'checkbox', checked });
    return { input, node: h('label', { class: 'row', style: 'gap:6px;margin-bottom:6px' }, input, h('span', {}, label)) };
  };
  const available = check('Alleen mensen die aangeven beschikbaar te zijn (freelance, zzp, interim, open to work)', true);
  const netherlands = check('Alleen in Nederland', true);
  const secondDegree = check('Alleen tweedegraads connecties (accepteren uitnodigingen vaker)', false);
  const url = h('input', { placeholder: 'https://www.linkedin.com/search/results/people/?keywords=...' });
  const pages = h('input', { type: 'number', min: 1, max: 10, value: 2 });
  const csv = h('textarea', { placeholder: 'Naam;LinkedIn;Functie;Bedrijf;Vacature\nJan Jansen;linkedin.com/in/jan-jansen;Developer;Acme;Java Developer' });
  const file = h('input', {
    type: 'file',
    accept: '.csv,text/csv',
    onchange: async () => {
      if (file.files[0]) csv.value = await file.files[0].text();
    },
  });
  const searchBtn = h(
    'button',
    {
      class: 'primary',
      onclick: async () => {
        searchBtn.disabled = true;
        searchBtn.textContent = 'Bezig met ophalen…';
        const r = await attempt(() => api('POST', '/search-import', {
            keywords: keywords.value,
            available: available.input.checked,
            netherlands: netherlands.input.checked,
            second_degree: secondDegree.input.checked,
            url: url.value,
            pages: Number(pages.value),
            vacancy: vacancy.value,
          }));
        searchBtn.disabled = false;
        searchBtn.textContent = 'Zoeken op LinkedIn';
        if (!r) return;
        toast(`${r.found} profielen gevonden, ${r.created} nieuw toegevoegd, ${r.duplicates} stonden er al in`);
        done();
      },
    },
    'Zoeken op LinkedIn',
  );
  const dlg = openDialog(
    h('h2', {}, 'Kandidaten importeren'),
    field('Vacature voor deze kandidaten (wordt gebruikt in de berichten)', vacancy),
    h('h2', {}, 'Zoeken op LinkedIn'),
    h('p', { class: 'muted small' }, 'De robot zoekt in het eigen browservenster en zet de gevonden profielen als "Nieuw" in je CRM. Er wordt nog niemand benaderd.'),
    field('Zoekwoorden', keywords),
    available.node,
    netherlands.node,
    secondDegree.node,
    field('Of plak de URL van een zoekopdracht die je zelf op LinkedIn hebt gefilterd (dan worden de keuzes hierboven genegeerd)', url),
    h('div', { class: 'row' }, field('Aantal pagina\'s (max. 10)', pages), searchBtn),
    h('h2', { style: 'margin-top:16px' }, 'Uit een CSV-bestand'),
    h('p', { class: 'muted small' }, 'Kolommen: Naam en LinkedIn zijn verplicht; Voornaam, Functie, Bedrijf, Locatie, E-mail, Vacature en Notities zijn optioneel.'),
    file,
    csv,
    h(
      'div',
      { class: 'row', style: 'margin-top:10px' },
      h(
        'button',
        {
          class: 'primary',
          onclick: async () => {
            const r = await attempt(() => api('POST', '/candidates/import-csv', { csv: csv.value, vacancy: vacancy.value }));
            if (!r) return;
            toast(`${r.created} toegevoegd, ${r.duplicates} stonden er al in, ${r.invalid} regels zonder naam of geldige LinkedIn-URL`);
            done();
          },
        },
        'CSV importeren',
      ),
      h('button', { onclick: () => dlg.close() }, 'Sluiten'),
    ),
  );
}

// ---------- Reeksen ----------

async function sequencesView() {
  const list = h('div');
  async function load() {
    const sequences = await api('GET', '/sequences');
    list.replaceChildren(
      ...sequences.map((s) => sequenceCard(s, load)),
      sequences.length ? '' : h('p', { class: 'muted' }, 'Nog geen reeksen.'),
    );
  }
  view.replaceChildren(
    h(
      'div',
      { class: 'row spread' },
      h('h1', {}, 'Reeksen'),
      h(
        'button',
        {
          class: 'primary',
          onclick: async () => {
            await attempt(() =>
              api('POST', '/sequences', { name: 'Nieuwe reeks', steps: [{ type: 'connect', delay_days: 0, template: '' }] }),
            );
            load();
          },
        },
        'Nieuwe reeks',
      ),
    ),
    h(
      'div',
      { class: 'card small' },
      h('strong', {}, 'Variabelen voor je berichten: '),
      Object.entries(meta.variables).map(([k, v]) => h('span', {}, h('code', {}, `{{${k}}}`), ` ${v}. `)),
      h('div', { class: 'muted', style: 'margin-top:6px' }, 'Ontbreekt een gebruikt veld bij een kandidaat, dan wordt het bericht niet verstuurd en krijgt de kandidaat de status "Aandacht nodig". Een reeks stopt vanzelf zodra de kandidaat reageert.'),
    ),
    list,
  );
  await load();
}

function sequenceCard(seq, reload) {
  const name = h('input', { value: seq.name, 'aria-label': 'Naam van de reeks', style: 'flex:1;min-width:200px;font-weight:600' });
  const steps = seq.steps.map((s) => ({ type: s.type, delay_days: s.delay_days, template: s.template }));
  const stepsBox = h('div');

  function renderSteps() {
    stepsBox.replaceChildren(
      ...steps.map((st, i) =>
        h(
          'div',
          { class: 'step' },
          h(
            'div',
            { class: 'row' },
            h('strong', {}, `Stap ${i + 1}`),
            h(
              'select',
              { 'aria-label': 'Soort stap', onchange: (e) => ((st.type = e.target.value), renderSteps()) },
              h('option', { value: 'connect', selected: st.type === 'connect' }, 'Uitnodiging (connectieverzoek)'),
              h('option', { value: 'message', selected: st.type === 'message' }, 'Bericht'),
            ),
            h('span', { class: 'muted' }, i === 0 ? 'direct bij de start' : 'na'),
            i === 0
              ? null
              : h('input', { type: 'number', min: 0, step: 1, value: st.delay_days, 'aria-label': 'Aantal dagen wachten', oninput: (e) => (st.delay_days = Number(e.target.value)) }),
            i === 0 ? null : h('span', { class: 'muted' }, 'dagen na de vorige stap'),
            h('button', { class: 'danger', style: 'margin-left:auto', onclick: () => (steps.splice(i, 1), renderSteps()) }, 'Verwijderen'),
          ),
          h('textarea', {
            value: st.template,
            'aria-label': `Tekst van stap ${i + 1}`,
            placeholder: st.type === 'connect' ? 'Notitie bij de uitnodiging (leeg = zonder notitie)' : 'Tekst van het bericht',
            oninput: (e) => (st.template = e.target.value),
          }),
          st.type === 'connect'
            ? h('div', { class: 'muted small' }, 'Wordt overgeslagen als je al verbonden bent. Het volgende bericht gaat pas uit nadat de uitnodiging is geaccepteerd.')
            : null,
        ),
      ),
    );
  }
  renderSteps();

  return h(
    'div',
    { class: 'card' },
    h(
      'div',
      { class: 'row', style: 'margin-bottom:12px' },
      name,
      h(
        'button',
        {
          class: 'primary',
          onclick: async () => {
            if (await attempt(() => api('POST', '/sequences', { id: seq.id, name: name.value, steps }))) toast('Reeks opgeslagen');
          },
        },
        'Opslaan',
      ),
      h(
        'button',
        {
          class: 'danger',
          onclick: async () => {
            if (!confirm(`Reeks "${seq.name}" verwijderen?`)) return;
            if (await attempt(() => api('DELETE', `/sequences/${seq.id}`))) reload();
          },
        },
        'Reeks verwijderen',
      ),
    ),
    stepsBox,
    h('button', { onclick: () => (steps.push({ type: 'message', delay_days: 3, template: '' }), renderSteps()) }, 'Stap toevoegen'),
  );
}

// ---------- Instellingen ----------

async function settingsView() {
  const { settings: s } = await api('GET', '/state');
  const num = (key, attrs = {}) => h('input', { type: 'number', min: 0, value: s[key], 'data-key': key, ...attrs });
  const days = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'].map((label, i) =>
    h('label', { class: 'row', style: 'gap:4px' }, h('input', { type: 'checkbox', value: i, checked: s.work_days.includes(i) }), label),
  );
  const dry = h('input', { type: 'checkbox', checked: s.dry_run });
  const sender = h('input', { value: s.sender_name });
  const start = h('input', { type: 'time', value: s.work_start });
  const end = h('input', { type: 'time', value: s.work_end });
  const form = h(
    'div',
    {},
    h(
      'div',
      { class: 'card' },
      h('h2', {}, 'Algemeen'),
      h('label', { class: 'row', style: 'margin-bottom:12px' }, dry, h('span', {}, 'Testmodus: alles doorlopen en invullen, maar niets versturen')),
      field('Jouw naam (voor {{mijn_naam}} in berichten)', sender),
    ),
    h(
      'div',
      { class: 'card' },
      h('h2', {}, 'Limieten'),
      h('p', { class: 'muted small' }, 'Deze limieten houden het volume beperkt. Hoe hoger je ze zet, hoe groter de kans dat LinkedIn je account beperkt.'),
      h(
        'div',
        { class: 'form-grid' },
        field('Uitnodigingen per dag', num('max_invites_per_day')),
        field('Uitnodigingen per 7 dagen', num('max_invites_per_week')),
        field('Berichten per dag', num('max_messages_per_day')),
        field('Profielbezoeken per dag', num('max_visits_per_day')),
        field('Minimale pauze tussen kandidaten (seconden)', num('min_delay_sec')),
        field('Maximale pauze tussen kandidaten (seconden)', num('max_delay_sec')),
        field('Maximale lengte notitie bij uitnodiging (tekens)', num('invite_note_max')),
      ),
    ),
    h(
      'div',
      { class: 'card' },
      h('h2', {}, 'Werktijden en wachttijden'),
      h('div', { class: 'row', style: 'margin-bottom:12px' }, h('span', { class: 'muted' }, 'Actief op:'), days),
      h(
        'div',
        { class: 'form-grid' },
        field('Vanaf', start),
        field('Tot', end),
        field('Uitnodiging laten vervallen na (dagen)', num('invite_wait_days')),
        field('Op reactie wachten na laatste bericht (dagen)', num('reply_wait_days')),
        field('Opnieuw controleren om de (dagen)', num('recheck_days', { step: 0.5 })),
      ),
    ),
  );
  const save = h(
    'button',
    {
      class: 'primary',
      onclick: async () => {
        const body = {
          dry_run: dry.checked,
          sender_name: sender.value,
          work_start: start.value,
          work_end: end.value,
          work_days: days.map((d) => d.querySelector('input')).filter((i) => i.checked).map((i) => Number(i.value)),
        };
        form.querySelectorAll('[data-key]').forEach((i) => (body[i.dataset.key] = Number(i.value)));
        if (body.max_delay_sec < body.min_delay_sec) return toast('De maximale pauze moet groter zijn dan de minimale', true);
        if (s.dry_run && !body.dry_run && !confirm('Testmodus uitzetten? Vanaf nu verstuurt de robot echte uitnodigingen en berichten.')) return;
        if (await attempt(() => api('PUT', '/settings', body))) {
          toast('Instellingen opgeslagen');
          settingsView();
        }
      },
    },
    'Opslaan',
  );
  view.replaceChildren(h('h1', {}, 'Instellingen'), form, save);
}

// ---------- Router ----------

const routes = { '': dashboard, kandidaten: candidates, reeksen: sequencesView, instellingen: settingsView };

async function route() {
  clearInterval(pollTimer);
  const [pathPart, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const name = pathPart in routes ? pathPart : '';
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === name));
  try {
    await routes[name](new URLSearchParams(query));
  } catch (err) {
    view.replaceChildren(h('div', { class: 'banner bad' }, `Kon de pagina niet laden: ${err.message}`));
  }
}

meta = await api('GET', '/meta');
window.addEventListener('hashchange', route);
route();
