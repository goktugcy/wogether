#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
data="$(mktemp -d)"
trap 'rm -r "$data"' EXIT
export DB_CONNECTION=sqlite DATABASE_URL="sqlite://$data/watch.sqlite?mode=rwc"
export SESSION_DRIVER=memory CACHE_STORE=memory QUEUE_CONNECTION=sync
export APP_ENV=local APP_DEBUG=false APP_URL=http://127.0.0.1:8787
export APP_KEY="base64:$(openssl rand -base64 32)"
export WATCH_EXTENSION_ORIGINS=
cargo build --locked --quiet
target/debug/laraparty migrate --force --no-interaction
target/debug/laraparty serve --host 127.0.0.1 --port 8787 &
server=$!
trap 'kill "$server" 2>/dev/null || true; wait "$server" || true; exit 0' INT TERM
wait "$server"
