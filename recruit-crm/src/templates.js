export const VARIABLES = {
  voornaam: 'Voornaam van de kandidaat',
  naam: 'Volledige naam',
  functie: 'Kopregel van het LinkedIn-profiel',
  bedrijf: 'Huidig bedrijf',
  locatie: 'Locatie',
  vacature: 'Vacature waarvoor je de kandidaat benadert',
  mijn_naam: 'Jouw naam (uit Instellingen)',
};

/**
 * Vult {{variabelen}} in. Geeft ook terug welke variabelen leeg bleven,
 * zodat er nooit een bericht met een gat erin de deur uit gaat.
 */
export function render(template, candidate, settings = {}) {
  const values = {
    voornaam: candidate.first_name,
    naam: candidate.name,
    functie: candidate.headline,
    bedrijf: candidate.company,
    locatie: candidate.location,
    vacature: candidate.vacancy,
    mijn_naam: settings.sender_name,
  };
  const missing = new Set();
  const unknown = new Set();
  const text = String(template || '').replace(/\{\{\s*([\w]+)\s*\}\}/g, (_, key) => {
    const k = key.toLowerCase();
    if (!(k in values)) {
      unknown.add(key);
      return '';
    }
    const v = values[k] ? String(values[k]).trim() : '';
    if (!v) missing.add(k);
    return v;
  });
  return { text: text.trim(), missing: [...missing], unknown: [...unknown] };
}
