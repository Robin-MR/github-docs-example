/** Kleine CSV-lezer: komma of puntkomma als scheidingsteken, aanhalingstekens toegestaan. */
export function parseCsv(text) {
  const src = String(text || '').replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] || '';
  const sep = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const filled = rows.filter((r) => r.some((c) => c.trim()));
  if (!filled.length) return [];
  const header = filled[0].map((h) => h.trim().toLowerCase());
  return filled.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] || '').trim()])));
}

const ALIASES = {
  name: ['naam', 'name', 'volledige naam', 'full name'],
  first_name: ['voornaam', 'first name', 'first_name'],
  last_name: ['achternaam', 'last name', 'last_name'],
  headline: ['functie', 'headline', 'kopregel', 'title', 'position'],
  company: ['bedrijf', 'company', 'werkgever'],
  location: ['locatie', 'location', 'plaats'],
  linkedin_url: ['linkedin', 'linkedin_url', 'linkedin url', 'url', 'profiel', 'profile url'],
  email: ['email', 'e-mail', 'e-mailadres', 'email address'],
  vacancy: ['vacature', 'vacancy'],
  notes: ['notities', 'notes', 'opmerkingen'],
};

/** Zet een CSV-rij met Nederlandse of Engelse kolomnamen om naar kandidaatvelden. */
export function mapCsvRow(row) {
  const out = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    const key = names.find((n) => row[n]);
    if (key) out[field] = row[key];
  }
  if (!out.name && (out.first_name || out.last_name)) {
    out.name = [out.first_name, out.last_name].filter(Boolean).join(' ');
  }
  delete out.last_name;
  return out;
}
