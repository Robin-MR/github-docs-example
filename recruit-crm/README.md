# Recruit CRM

Een app die op je eigen computer draait en kandidaten automatisch via LinkedIn benadert:
uitnodiging, opvolgberichten, en alles bijgehouden in een CRM. De app bestuurt een Chrome-venster
met Playwright, alsof je zelf klikt en typt.

## Wat het doet

- **CRM**: kandidaten met vacature, status, notities en de volledige contacthistorie.
- **Reeksen**: stappen met wachttijden, bijvoorbeeld uitnodiging, na acceptatie een bericht,
  5 dagen later een opvolgbericht. Berichten gebruiken variabelen zoals `{{voornaam}}` en `{{vacature}}`.
- **Robot**: voert de reeksen uit binnen je werktijden en daglimieten, ziet wanneer een uitnodiging
  is geaccepteerd en stopt de reeks zodra een kandidaat reageert.
- **Kandidaten vinden**: typ zoekwoorden (bijvoorbeeld "java developer") en de robot zoekt zelf op
  LinkedIn, optioneel alleen in Nederland en alleen mensen die in hun profiel aangeven beschikbaar te
  zijn (freelance, zzp, interim, open to work). Je kunt ook de URL van een eigen zoekopdracht plakken
  of een CSV-bestand importeren. Gevonden profielen komen als "Nieuw" in het CRM; benaderen gebeurt pas
  als je ze in een reeks zet.

## Installeren en starten

Nodig: [Node.js](https://nodejs.org) 22.13 of nieuwer en Google Chrome.

```
npm install
npm start
```

Open daarna <http://localhost:3210>.

Op een Mac kan het ook zonder terminal: dubbelklik in Finder op `start-mac.command`. Dat installeert de
onderdelen als dat nog niet is gebeurd, start de app en opent hem in je browser.

## Eerste gebruik

1. Klik op het dashboard op **LinkedIn openen** en log in het geopende Chrome-venster in.
   Dit venster heeft een eigen profiel (map `data/browser-profile`), los van je gewone Chrome,
   en onthoudt je sessie.
2. Vul bij **Instellingen** je naam in en loop de limieten na.
3. Voeg bij **Kandidaten** mensen toe (handmatig, CSV of zoekopdracht), selecteer ze en klik
   **In reeks zetten**.
4. Klik op **Starten**. De **testmodus** staat standaard aan: de robot bezoekt de profielen en vult
   uitnodigingen en berichten in, maar verstuurt niets. Op het dashboard zie je wat er verstuurd
   zou zijn.
5. Ziet dat er goed uit, zet dan de testmodus uit bij Instellingen. Vanaf dat moment verstuurt de
   robot echt.

Laat de computer aan en het Chrome-venster open zolang de robot moet werken.

## Wat je moet weten

- **Niet getest op de echte LinkedIn.** De robot is getest tegen nagebouwde LinkedIn-pagina's
  (`test/mock-linkedin.js`), niet tegen linkedin.com zelf. De knoppen en paginaopbouw waar de robot
  naar zoekt staan in `src/linkedin/selectors.js` en zijn naar beste weten ingevuld. Gebruik de
  testmodus om te zien of alles op jouw account werkt; vindt de robot een knop niet, dan is dat
  bestand de plek om het aan te passen.
- **Accountrisico.** Geautomatiseerd berichten sturen is in strijd met de gebruiksvoorwaarden van
  LinkedIn; je account kan worden beperkt of geblokkeerd. De daglimieten en pauzes houden het volume
  laag. Vraagt LinkedIn om een extra controle of meldt het een limiet, dan stopt de robot en lost
  hij dat niet zelf op.
- **Reacties herkennen** gebeurt door het gesprek te openen en te kijken wie het laatste bericht
  stuurde. Reageert iemand langs een andere weg, zet de kandidaat dan zelf op "Gereageerd"; een
  handmatige statuswijziging stopt de reeks altijd.
- **Zoeken op beschikbaarheid** gaat op woorden in het profiel. Het echte filter "Open to work" bestaat
  alleen in LinkedIn Recruiter; wie dat alleen voor recruiters heeft aangezet, vind je zo niet. Gratis
  LinkedIn-accounts kunnen per maand maar een beperkt aantal zoekopdrachten doen.
- **Notities bij uitnodigingen** zijn bij gratis LinkedIn-accounts beperkt in aantal en lengte.
  Laat de tekst van de uitnodigingsstap leeg om zonder notitie uit te nodigen.
- **Privacy (AVG).** Je slaat persoonsgegevens van kandidaten op. Zorg voor een grondslag, informeer
  kandidaten, en gebruik de status "Niet benaderen" voor wie dat vraagt; die kandidaten kunnen niet
  meer in een reeks worden gezet. Verwijderen wist ook de historie.
- **Alleen lokaal.** De app is alleen bereikbaar vanaf je eigen computer en heeft geen inlog.
  Alle gegevens staan in de map `data/` (staat niet in git). Maak daar zelf een back-up van.

## Instellingen via omgevingsvariabelen

| Variabele | Betekenis |
| --- | --- |
| `PORT` | Poort van de app (standaard 3210) |
| `DATA_DIR` | Map voor database en browserprofiel (standaard `data/`) |
| `BROWSER_CHANNEL` | Browser die Playwright start, bijvoorbeeld `chrome` (standaard) of `msedge` |
| `BROWSER_PATH` | Pad naar een browser als die niet op de standaardplek staat |

## Tests

```
npm test
```

De browsertests starten Chrome zonder venster. Staat Chrome niet op de standaardplek, geef dan
`BROWSER_PATH` mee.

## Opbouw

| Bestand | Rol |
| --- | --- |
| `src/server.js` | Webserver en API |
| `src/db.js` | Database (SQLite) en instellingen |
| `src/engine.js` | Bepaalt per kandidaat de volgende stap van de reeks |
| `src/worker.js` | De robot: werktijden, limieten, pauzes, foutafhandeling |
| `src/linkedin/driver.js` | Handelingen op LinkedIn via Playwright |
| `src/linkedin/selectors.js` | Knopteksten en paginaopbouw van LinkedIn |
| `public/` | Het scherm |
