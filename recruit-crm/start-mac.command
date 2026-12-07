#!/bin/bash
# Dubbelklik op dit bestand om Recruit CRM op een Mac te starten.
cd "$(dirname "$0")" || exit 1

stop() {
  echo
  echo "$1"
  read -n 1 -s -r -p "Druk op een toets om dit venster te sluiten."
  exit 1
}

command -v node >/dev/null || stop "Node.js is niet geïnstalleerd. Download de installer op https://nodejs.org en probeer het daarna opnieuw."
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)' \
  || stop "Je Node.js-versie ($(node --version)) is te oud. Installeer de nieuwste versie van https://nodejs.org."

if [ ! -d node_modules ]; then
  echo "Eerste keer: onderdelen installeren..."
  npm install || stop "Installeren is mislukt. Controleer je internetverbinding en probeer het opnieuw."
fi

PORT="${PORT:-3210}"
if command -v open >/dev/null; then
  (sleep 2; open "http://localhost:$PORT") &
fi
echo "Recruit CRM start. Laat dit venster open; sluit het om de app te stoppen."
npm start || stop "De app is gestopt. Draait hij misschien al in een ander venster? Open dan http://localhost:$PORT."
