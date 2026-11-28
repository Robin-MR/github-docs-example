/**
 * Alles wat afhangt van hoe LinkedIn zijn pagina's opbouwt staat in dit ene bestand.
 * LinkedIn past zijn site regelmatig aan; als de robot een knop niet meer vindt,
 * is dit de plek om het te herstellen. Teksten staan er in het Engels én Nederlands in,
 * omdat de knopteksten afhangen van de taal van je LinkedIn-account.
 */

export const TEXT = {
  // Knoppen op het profiel (toegankelijke naam: zichtbare tekst of aria-label)
  connect: /^(connect|connectie maken|verbinden)$|invite .+ to connect|nodig .+ uit om|uitnodigen om .*connectie/i,
  pending: /^(pending|in behandeling|in afwachting)/i,
  message: /^(message|bericht)\b/i,
  more: /^(more|meer)$|more actions|meer acties/i,

  // Venster van de uitnodiging
  addNote: /^(add a note|notitie toevoegen)$/i,
  send: /^(send|send invitation|verzenden|versturen|uitnodiging verzenden)$/i,
  sendWithoutNote: /^(send without a note|verzenden zonder notitie)$/i,
  dismiss: /^(dismiss|sluiten|annuleren|cancel)$/i,
  inviteLimit: /weekly invitation limit|invitation limit|wekelijkse limiet|limiet voor uitnodigingen/i,

  // Berichtenvenster
  closeBubble: /close your|^close|sluiten|^sluit/i,

  // Graad van de connectie
  firstDegreeBadge: /\b(1st|1e)\b/i,
  firstDegreeText: /1st degree connection|connectie in de 1e graad|1e-graads|·\s*(1st|1e)\b/i,
};

export const CSS = {
  // Bovenste kaart van het profiel: de sectie met de naam (h1) en de actieknoppen
  topCard: 'main section:has(h1)',
  headline: '.text-body-medium',
  distance: '.dist-value, .distance-badge',

  dialog: '[role="dialog"], [role="alertdialog"]',

  bubble: '.msg-overlay-conversation-bubble',
  messageEditor: '.msg-form__contenteditable[contenteditable="true"]',
  messageSend: 'button.msg-form__send-button, .msg-form button[type="submit"]',
  messageItem: '.msg-s-event-listitem',
  messageItemOtherClass: 'msg-s-event-listitem--other',
  messageBody: '.msg-s-event-listitem__body',
  messageSender: '.msg-s-message-group__name',

  // Uitgelogde (openbare) profielpagina
  loggedOut: 'a.nav__button-secondary, a[data-tracking-control-name*="nav-header-signin"]',
};

/** Paden waar LinkedIn je heen stuurt als de sessie niet (meer) geldig is. */
export const SESSION_PATHS = {
  login: /^\/(login|uas\/login|authwall|signup)/,
  checkpoint: /^\/checkpoint/,
};
