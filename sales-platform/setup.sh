#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
docker compose up -d --wait postgres mongo
docker compose build web worker importer
if [[ "${1:-}" == "--demo" ]]; then
  docker compose run --rm importer npm run import -- /data/demo.csv
elif [[ -f data/transactions.csv ]]; then
  docker compose run --rm importer npm run import -- /data/transactions.csv
else
  echo 'No CSV imported. Place your data in data/transactions.csv or run bash setup.sh --demo.'
fi
docker compose up -d web worker
echo 'Open http://localhost:3000'
