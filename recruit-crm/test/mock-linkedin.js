import http from 'node:http';

/**
 * Een nagebouwd stukje LinkedIn om de robot tegen te testen zonder echt account.
 * De opbouw (klassen, rollen, knopteksten) volgt wat src/linkedin/selectors.js verwacht.
 * Dit bewijst dat de robot zelf klopt, niet dat de echte LinkedIn-pagina er nog zo uitziet.
 */
export async function startMock(people) {
  const state = { people, loggedIn: true, decoyInvites: 0 };

  const profilePage = (slug) => `<!doctype html><html lang="nl"><head><meta charset="utf-8"><title>${people[slug].name}</title></head>
<body><main>
  <section class="top-card"><h1></h1><span class="dist-value"></span><div class="text-body-medium"></div><div id="actions"></div></section>
  <section><h2>Mensen die u misschien kent</h2><ul><li>Piet Lokaas
    <button id="decoy" aria-label="Nodig Piet Lokaas uit om connectie te maken">Connectie maken</button></li></ul></section>
</main><div id="overlays"></div>
<script>
const SLUG = ${JSON.stringify(slug)};
const api = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
const el = (tag, attrs = {}, text) => { const e = document.createElement(tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
const L = (p, nl, en) => (p.lang === 'en' ? en : nl);
document.getElementById('decoy').onclick = () => api('/api/decoy');

async function render() {
  const all = await api('/api/state');
  const p = all[SLUG];
  document.querySelector('h1').textContent = p.name;
  document.querySelector('.dist-value').textContent = p.connection === 'verbonden' ? L(p, '1e', '1st') : L(p, '2e', '2nd');
  document.querySelector('.text-body-medium').textContent = p.headline || '';
  const actions = document.getElementById('actions');
  actions.replaceChildren();
  const connect = (tag) => {
    const b = el(tag, { 'aria-label': L(p, 'Nodig ' + p.name + ' uit om connectie te maken', 'Invite ' + p.name + ' to connect') }, L(p, 'Connectie maken', 'Connect'));
    if (tag !== 'button') b.setAttribute('role', 'button');
    b.onclick = () => inviteDialog(p);
    return b;
  };
  if (p.connection === 'verbonden') {
    const b = el('button', { 'aria-label': L(p, 'Bericht sturen aan ' + p.name, 'Message ' + p.name) }, L(p, 'Bericht', 'Message'));
    b.onclick = async () => { await api('/api/open', { slug: SLUG }); render(); };
    actions.append(b);
  } else if (p.connection === 'uitgenodigd') {
    actions.append(el('button', { 'aria-label': L(p, 'In behandeling, klik om de uitnodiging aan ' + p.name + ' in te trekken', 'Pending, click to withdraw invitation sent to ' + p.name) }, L(p, 'In behandeling', 'Pending')));
  } else if (p.connectInMore) {
    actions.append(el('button', {}, L(p, 'Volgen', 'Follow')));
    const more = el('button', { 'aria-label': L(p, 'Meer acties', 'More actions') }, L(p, 'Meer', 'More'));
    const menu = el('div', { hidden: '' });
    menu.append(connect('div'));
    more.onclick = () => menu.toggleAttribute('hidden');
    actions.append(more, menu);
  } else {
    actions.append(connect('button'));
  }

  const overlays = document.getElementById('overlays');
  overlays.replaceChildren();
  for (const slug of Object.keys(all)) {
    const q = all[slug];
    if (!q.open) continue;
    const bubble = el('div', { class: 'msg-overlay-conversation-bubble' });
    const header = el('header');
    const close = el('button', { 'aria-label': 'Uw gesprek met ' + q.name + ' sluiten' }, 'x');
    close.onclick = async () => { await api('/api/close', { slug }); render(); };
    header.append(el('span', {}, q.name), close);
    const list = el('ul');
    for (const m of q.thread) {
      const li = el('li', { class: 'msg-s-message-list__event' });
      const item = el('div', { class: 'msg-s-event-listitem' + (m.from === 'them' ? ' msg-s-event-listitem--other' : '') });
      item.append(el('p', { class: 'msg-s-event-listitem__body' }, m.text));
      li.append(item);
      list.append(li);
    }
    const form = el('form', { class: 'msg-form' });
    const editor = el('div', { class: 'msg-form__contenteditable', contenteditable: 'true', role: 'textbox', style: 'min-height:40px;border:1px solid #999;white-space:pre-wrap' });
    const send = el('button', { class: 'msg-form__send-button', type: 'submit', disabled: '' }, 'Verzenden');
    editor.oninput = () => { send.disabled = !editor.innerText.trim(); };
    form.onsubmit = async (e) => { e.preventDefault(); await api('/api/message', { slug, text: editor.innerText }); render(); };
    form.append(editor, send);
    bubble.append(header, list, form);
    overlays.append(bubble);
  }
}

function inviteDialog(p) {
  const d = el('div', { role: 'dialog', style: 'border:2px solid #333;padding:8px' });
  const closeBtn = el('button', { 'aria-label': 'Sluiten' }, 'x');
  closeBtn.onclick = () => d.remove();
  if (p.inviteLimit) {
    d.append(closeBtn, el('p', {}, 'U hebt de wekelijkse limiet voor uitnodigingen bereikt.'));
    document.body.append(d);
    return;
  }
  const send = async (note) => { await api('/api/invite', { slug: SLUG, note }); d.remove(); render(); };
  const add = el('button', {}, L(p, 'Notitie toevoegen', 'Add a note'));
  const without = el('button', {}, L(p, 'Verzenden zonder notitie', 'Send without a note'));
  without.onclick = () => send('');
  add.onclick = () => {
    const ta = el('textarea', { name: 'message' });
    const go = el('button', {}, L(p, 'Verzenden', 'Send'));
    go.onclick = () => send(ta.value);
    d.replaceChildren(closeBtn, ta, go);
  };
  d.append(closeBtn, el('h2', {}, 'Notitie toevoegen aan uw uitnodiging?'), add, without);
  document.body.append(d);
}
render();
</script></body></html>`;

  const searchPage = (page) => {
    const pages = {
      1: [
        { slug: 'sara-de-vries', name: 'Sara de Vries', headline: 'Senior Java Developer bij Acme', location: 'Utrecht, Nederland' },
        { slug: 'tom-bakker', name: 'Tom Bakker', headline: 'Backend Engineer', location: 'Amsterdam' },
      ],
      2: [{ slug: 'eva-smit', name: 'Eva Smit', headline: 'DevOps Engineer bij Cloudly', location: 'Rotterdam' }],
    };
    const items = (pages[page] || [])
      .map(
        (r) => `<li><a href="/in/${r.slug}?miniProfileUrn=abc"><img alt=""></a>
        <a href="/in/${r.slug}?miniProfileUrn=abc"><span aria-hidden="true">${r.name}</span><span class="visually-hidden">Profiel van ${r.name} weergeven</span></a>
        <div>• 2e</div><div>${r.headline}</div><div>${r.location}</div>
        <div><a href="/in/gedeelde-kennis/">Henk Gedeeld</a> is een gemeenschappelijke connectie</div>
        <button>Connectie maken</button></li>`,
      )
      .join('');
    return `<!doctype html><html><head><meta charset="utf-8"></head><body><main><ul>${items}</ul></main></body></html>`;
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (code, type, body, headers = {}) => {
      res.writeHead(code, { 'content-type': type, ...headers });
      res.end(body);
    };
    if (req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = raw ? JSON.parse(raw) : {};
        const p = people[body.slug];
        if (url.pathname === '/api/invite') {
          p.connection = 'uitgenodigd';
          p.invites = (p.invites || 0) + 1;
          p.note = body.note;
        } else if (url.pathname === '/api/message') {
          p.thread.push({ from: 'me', text: body.text.replace(/\n$/, '') });
        } else if (url.pathname === '/api/open') {
          p.open = true;
        } else if (url.pathname === '/api/close') {
          p.open = false;
        } else if (url.pathname === '/api/decoy') {
          state.decoyInvites += 1;
        }
        send(200, 'application/json', JSON.stringify(people));
      });
      return;
    }
    if (url.pathname === '/login') return send(200, 'text/html', '<main><h1>Inloggen</h1></main>');
    if (!state.loggedIn) return send(302, 'text/plain', '', { location: '/login' });
    if (url.pathname === '/feed/') return send(200, 'text/html', '<main><h1>Feed</h1></main>');
    const m = url.pathname.match(/^\/in\/([^/]+)\/?$/);
    if (m && people[m[1]]) return send(200, 'text/html', profilePage(m[1]));
    if (url.pathname.startsWith('/search/')) state.lastSearch = url;
    if (url.pathname.startsWith('/search/')) return send(200, 'text/html', searchPage(Number(url.searchParams.get('page')) || 1));
    send(404, 'text/plain', 'not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    state,
    people,
    profileUrl: (slug) => `${base}/in/${slug}/`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
