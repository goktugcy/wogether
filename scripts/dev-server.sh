#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
mkdir -p storage/app
export DB_CONNECTION=sqlite
export DATABASE_URL="${WATCH_DATABASE_URL:-sqlite://storage/app/watch.sqlite?mode=rwc}"
export SESSION_DRIVER=memory CACHE_STORE=memory QUEUE_CONNECTION=sync
export SERVER_PORT="${WATCH_PORT:-8000}"
export APP_URL="${WATCH_PUBLIC_URL:-http://127.0.0.1:$SERVER_PORT}"
export SERVER_HOST=127.0.0.1
if [ ! -f .env ]; then
  cp .env.example .env
fi
if ! grep -Eq '^APP_KEY=.+' .env && [ -z "${APP_KEY:-}" ]; then
  cargo run --locked -- key:generate --no-interaction
fi
cargo run --locked -- migrate --force --no-interaction
exec cargo run --locked -- serve
