#!/usr/bin/env bash
# One-command local production + PostgreSQL + temporary HTTPS watch link.
# Run from an extracted hardware export on your own computer. Requires Docker with Compose.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v docker >/dev/null || { echo 'Install Docker Desktop first: https://docs.docker.com/get-started/get-docker/'; exit 1; }
docker compose version >/dev/null
if [ ! -f .env.hardware ]; then
  umask 077
  secret=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
  printf 'POSTGRES_PASSWORD=%s\n' "$secret" > .env.hardware
fi
echo 'Building the production app. Source map data stays in separate files, not the JavaScript bundle.'
docker compose --env-file .env.hardware -f compose.hardware.yml up --build -d
for n in $(seq 1 90); do
  link=$(docker compose --env-file .env.hardware -f compose.hardware.yml logs --no-color tunnel 2>/dev/null | grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -n1 || true)
  if [ -n "$link" ]; then
    echo "WATCH LINK: $link/wrist?wearable=1&entry=complication"
    echo 'Send this to your watch using Messages/Mail. Keep Docker running.'
    echo 'URL changes on tunnel restart. Maps saved on the old origin do not transfer to a new hostname.'
    echo 'Use a named tunnel and a stable domain for ongoing offline use.'
    exit 0
  fi
  sleep 2
done
echo 'No public link was provisioned. Read: docker compose --env-file .env.hardware -f compose.hardware.yml logs tunnel'
exit 1
