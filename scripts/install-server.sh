#!/bin/sh
set -eu
umask 077

version='__WOGETHER_VERSION__'
architecture='__WOGETHER_ARCH__'
directory="${XDG_DATA_HOME:-$HOME/.local/share}/wogether"
domain=
port=

fail() { printf '%s\n' "$*" >&2; exit 1; }

usage() {
    printf '%s\n' "Wogether $version for Linux $architecture" \
        "Usage: sh $0 [--domain watch.example.com] [--directory PATH] [--port NUMBER]" \
        "Requires a running Docker Engine with Docker Compose v2." \
        "Use --domain for automatic HTTPS. The default install listens on loopback." \
        "Existing installations keep their .env and database volume."
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --help|-h) usage; exit 0 ;;
        --domain|--directory|--port)
            [ "$#" -ge 2 ] && [ -n "$2" ] || fail "Missing value for $1"
            case "$1" in
                --domain) domain=$2 ;;
                --directory) directory=$2 ;;
                --port) port=$2 ;;
            esac
            shift 2
            ;;
        *) fail "Unknown option: $1" ;;
    esac
done

if [ -n "$domain" ]; then
    printf '%s\n' "$domain" | LC_ALL=C grep -Eq '^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+$' ||
        fail 'Use a DNS hostname with --domain, such as watch.example.com.'
fi
if [ -n "$port" ]; then
    case "$port" in *[!0-9]*|0*) fail 'Use a port from 1 through 65535.' ;; esac
    [ "${#port}" -le 5 ] && [ "$port" -le 65535 ] || fail 'Use a port from 1 through 65535.'
fi

command -v docker >/dev/null 2>&1 || fail 'Install Docker Engine and Docker Compose v2 first.'
docker compose version >/dev/null || fail 'Docker Compose v2 is required.'
case "$(docker info --format '{{.OSType}}/{{.Architecture}}')" in
    linux/x86_64|linux/amd64) host_architecture=amd64 ;;
    linux/aarch64|linux/arm64) host_architecture=arm64 ;;
    *) fail 'A running Linux Docker engine on amd64 or arm64 is required.' ;;
esac
[ "$architecture" = "$host_architecture" ] || fail "This package needs $architecture. Download the $host_architecture package."

payload=$(awk '/^__WOGETHER_PAYLOAD__$/ { print NR + 1; exit }' "$0")
[ -n "$payload" ] || fail 'The installer archive is missing.'
case "$directory" in /*) ;; *) directory="$PWD/$directory" ;; esac
mkdir -p "$directory"
directory=$(cd "$directory" && pwd -P)

marker="$directory/.wogether-install"
if [ ! -f "$marker" ] && { [ -e "$directory/.env" ] || [ -e "$directory/compose.yaml" ] || [ -e "$directory/docker" ]; }; then
    fail "Choose another directory. $directory already contains configuration."
fi
lock="$directory/.install.lock"
mkdir "$lock" 2>/dev/null || fail "Another installation is running in $directory."
staging=
trap 'if [ -n "$staging" ]; then rm -rf "$staging"; fi; rmdir "$lock"' EXIT
trap 'exit 1' HUP INT TERM
staging=$(mktemp -d)
tail -n "+$payload" "$0" | tar -xzf - -C "$staging"
touch "$marker"

if [ -f "$directory/.env" ]; then
    if [ -n "$domain" ] && ! grep -Fqx "WATCH_DOMAIN=$domain" "$directory/.env"; then
        fail "Update WATCH_DOMAIN and WATCH_PUBLIC_URL in $directory/.env, then run the installer again."
    fi
    if [ -n "$port" ] && ! grep -Fqx "WATCH_PORT=$port" "$directory/.env"; then
        fail "Update WATCH_PORT in $directory/.env, then run the installer again."
    fi
else
    password=$(od -An -N24 -tx1 /dev/urandom | tr -d '[:space:]')
    [ "${#password}" -eq 48 ] || fail 'Could not generate the administrator password.'
    port=${port:-8000}
    if [ -n "$domain" ]; then
        url="https://$domain"
    else
        url="http://127.0.0.1:$port"
    fi
    printf 'WATCH_DOMAIN=%s\nWATCH_PUBLIC_URL=%s\nWATCH_PORT=%s\nWATCH_ADMIN_PASSWORD=%s\n' \
        "$domain" "$url" "$port" "$password" > "$staging/.env"
    cp "$staging/.env" "$directory/.env"
fi

docker image load --input "$staging/wogether-image.tar"
mkdir -p "$directory/docker"
cp "$staging/Caddyfile" "$directory/docker/Caddyfile"
cp "$staging/compose.yaml" "$directory/compose.yaml"

cd "$directory"
compose() { docker compose --file compose.yaml --env-file .env "$@"; }
if grep -Eq '^WATCH_DOMAIN=.+$' .env; then
    set -- --profile tls
fi
if ! compose "$@" up --no-build --wait --wait-timeout 180; then
    compose "$@" ps -a
    compose "$@" logs --no-color --tail 30
    exit 1
fi

url=$(sed -n 's/^WATCH_PUBLIC_URL=//p' .env)
printf '\nWogether %s installed in %s\n' "$version" "$directory"
if [ -n "$url" ]; then
    printf 'Server: %s\nAdministration: %s/admin\n' "$url" "$url"
fi
printf 'The private .env file contains WATCH_ADMIN_PASSWORD.\n'
exit 0
