#!/bin/sh
set -eu
umask 077

if [ -z "${APP_KEY:-}" ]; then
  key_file="${WATCH_DATA_DIR:-/app/storage/app}/.app-key"
  if [ ! -s "$key_file" ]; then
    generated="$(laraparty key:generate --show --no-interaction)"
    case "$generated" in
      base64:*) ;;
      *) printf '%s\n' 'Could not generate an application key.' >&2; exit 1 ;;
    esac
    printf '%s\n' "$generated" > "$key_file.new"
    mv "$key_file.new" "$key_file"
  fi
  APP_KEY="$(cat "$key_file")"
  export APP_KEY
fi

if [ "${1:-}" = 'serve' ]; then
  laraparty migrate --force --no-interaction
fi
exec laraparty "$@"
