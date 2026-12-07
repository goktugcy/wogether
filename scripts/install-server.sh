#!/bin/sh
set -eu
umask 077

version='__WOGETHER_VERSION__'
architecture='__WOGETHER_ARCH__'
directory="${XDG_DATA_HOME:-$HOME/.local/share}/wogether"
domain=
port=
admin_user=
admin_password=
generated_password=
auto_update=1
interactive=
if [ -t 0 ] && [ -t 1 ]; then interactive=1; fi

fail() { printf '%s\n' "$*" >&2; exit 1; }

usage() {
    printf '%s\n' "Wogether $version for Linux $architecture" \
        "Usage: sh $0 [--domain watch.example.com] [--admin-user NAME] [--directory PATH] [--port NUMBER] [--no-auto-update]" \
        "Requires a running Docker Engine with Docker Compose v2." \
        "In a terminal, setup asks for the domain and the administrator username and password." \
        "Without a terminal, it uses the options and generates the administrator password." \
        "Use --domain for automatic HTTPS. The default install listens on loopback." \
        "Existing installations keep their .env and database volume." \
        "The server installs new releases hourly while no one is connected, unless you pass --no-auto-update." \
        "Afterwards, the wogether command checks, updates, and removes the server."
}

valid_domain() {
    printf '%s\n' "$1" | LC_ALL=C grep -Eq '^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+$'
}

valid_username() {
    printf '%s\n' "$1" | LC_ALL=C grep -Eq '^[A-Za-z0-9._@-]{1,64}$'
}

# The password is stored single-quoted in .env, where Compose cannot escape quotes or backslashes.
check_password() {
    bytes=$(($(printf '%s' "$1" | wc -c)))
    if [ "$bytes" -lt 16 ] || [ "$bytes" -gt 72 ]; then
        printf '%s\n' 'Use 16 to 72 characters.' >&2
        return 1
    fi
    case "$1" in
        *\'*|*\\*) printf '%s\n' "Do not use ' or \\ in the password." >&2; return 1 ;;
    esac
}

ask() {
    printf '%s' "$1"
    IFS= read -r answer || fail 'Setup cancelled.'
}

ask_secret() {
    printf '%s' "$1"
    stty -echo
    IFS= read -r answer || answer=
    stty echo
    printf '\n'
}

prompt_domain() {
    printf '%s\n' 'Point the domain DNS A record to this server first. Leave it empty to listen only on this machine.'
    while :; do
        ask 'Domain for HTTPS, such as watch.example.com: '
        domain=$answer
        [ -z "$domain" ] || valid_domain "$domain" && return
        printf '%s\n' 'Use a DNS hostname, such as watch.example.com.' >&2
    done
}

prompt_username() {
    while :; do
        ask "Administrator username [$1]: "
        admin_user=${answer:-$1}
        valid_username "$admin_user" && return
        printf '%s\n' 'Use up to 64 letters, digits, dots, dashes, underscores, or @.' >&2
    done
}

prompt_password() {
    while :; do
        ask_secret 'Administrator password (16-72 characters, leave empty to generate one): '
        if [ -z "$answer" ]; then
            admin_password=
            return
        fi
        check_password "$answer" || continue
        admin_password=$answer
        ask_secret 'Repeat the password: '
        [ "$answer" = "$admin_password" ] && return
        printf '%s\n' 'The passwords do not match.' >&2
    done
}

generate_password() {
    admin_password=$(od -An -N24 -tx1 /dev/urandom | tr -d '[:space:]')
    [ "${#admin_password}" -eq 48 ] || fail 'Could not generate the administrator password.'
    generated_password=1
}

install_script() {
    cp "$staging/$1" "$directory/$1.new"
    chmod 700 "$directory/$1.new"
    mv "$directory/$1.new" "$directory/$1"
}

# Leave a wogether command alone while it still manages another installation.
link_command() {
    bin=/usr/local/bin
    [ "$(id -u)" -eq 0 ] || bin=$HOME/.local/bin
    link=$bin/wogether
    if [ -L "$link" ]; then
        current=$(readlink "$link")
        [ "$current" = "$directory/wogether" ] || [ ! -e "$current" ] || return 1
    elif [ -e "$link" ]; then
        return 1
    fi
    mkdir -p "$bin" && ln -sfn "$directory/wogether" "$link"
}

set_env() {
    { grep -v "^$1=" "$directory/.env" || true; printf '%s=%s\n' "$1" "$2"; } > "$directory/.env.new"
    mv "$directory/.env.new" "$directory/.env"
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --help|-h) usage; exit 0 ;;
        --no-auto-update) auto_update=; shift ;;
        --domain|--directory|--port|--admin-user)
            [ "$#" -ge 2 ] && [ -n "$2" ] || fail "Missing value for $1"
            case "$1" in
                --domain) domain=$2 ;;
                --directory) directory=$2 ;;
                --port) port=$2 ;;
                --admin-user) admin_user=$2 ;;
            esac
            shift 2
            ;;
        *) fail "Unknown option: $1" ;;
    esac
done

if [ -n "$domain" ]; then
    valid_domain "$domain" || fail 'Use a DNS hostname with --domain, such as watch.example.com.'
fi
if [ -n "$port" ]; then
    case "$port" in *[!0-9]*|0*) fail 'Use a port from 1 through 65535.' ;; esac
    [ "${#port}" -le 5 ] && [ "$port" -le 65535 ] || fail 'Use a port from 1 through 65535.'
fi
if [ -n "$admin_user" ]; then
    valid_username "$admin_user" ||
        fail 'Use up to 64 letters, digits, dots, dashes, underscores, or @ with --admin-user.'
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
trap 'if [ -n "$interactive" ]; then stty echo 2>/dev/null || true; fi; if [ -n "$staging" ]; then rm -rf "$staging"; fi; rmdir "$lock"' EXIT
trap 'exit 1' HUP INT TERM

if [ -f "$directory/.env" ]; then
    if [ -n "$domain" ] && ! grep -Fqx "WATCH_DOMAIN=$domain" "$directory/.env"; then
        fail "Update WATCH_DOMAIN and WATCH_PUBLIC_URL in $directory/.env, then run the installer again."
    fi
    if [ -n "$port" ] && ! grep -Fqx "WATCH_PORT=$port" "$directory/.env"; then
        fail "Update WATCH_PORT in $directory/.env, then run the installer again."
    fi
    if [ -n "$interactive" ]; then
        ask 'Change the administrator username and password? [y/N]: '
        case "$answer" in
            [yY]|[yY][eE][sS])
                current=$(sed -n 's/^WATCH_ADMIN_USERNAME=//p' "$directory/.env")
                [ -n "$admin_user" ] || prompt_username "${current:-admin}"
                prompt_password
                [ -n "$admin_password" ] || generate_password
                ;;
        esac
    fi
else
    if [ -n "$interactive" ]; then
        printf 'Wogether %s setup\n\n' "$version"
        [ -n "$domain" ] || prompt_domain
        [ -n "$admin_user" ] || prompt_username admin
        prompt_password
    fi
    admin_user=${admin_user:-admin}
    [ -n "$admin_password" ] || generate_password
fi

staging=$(mktemp -d)
tail -n "+$payload" "$0" | tar -xzf - -C "$staging"
touch "$marker"

if [ -f "$directory/.env" ]; then
    if [ -n "$admin_user" ]; then set_env WATCH_ADMIN_USERNAME "$admin_user"; fi
    if [ -n "$admin_password" ]; then set_env WATCH_ADMIN_PASSWORD "'$admin_password'"; fi
else
    port=${port:-8000}
    if [ -n "$domain" ]; then
        url="https://$domain"
    else
        url="http://127.0.0.1:$port"
    fi
    printf "WATCH_DOMAIN=%s\nWATCH_PUBLIC_URL=%s\nWATCH_PORT=%s\nWATCH_ADMIN_USERNAME=%s\nWATCH_ADMIN_PASSWORD='%s'\n" \
        "$domain" "$url" "$port" "$admin_user" "$admin_password" > "$staging/.env"
    cp "$staging/.env" "$directory/.env"
fi

docker image load --input "$staging/wogether-image.tar"
mkdir -p "$directory/docker"
cp "$staging/Caddyfile" "$directory/docker/Caddyfile"
cp "$staging/compose.yaml" "$directory/compose.yaml"
install_script wogether
install_script uninstall.sh
[ -n "$auto_update" ] || touch "$directory/.auto-update-off"
if [ ! -f "$directory/.auto-update-off" ]; then
    "$directory/wogether" --auto-update on || printf '%s\n' 'Update the server with wogether --update.' >&2
fi
manage="$directory/wogether"
if link_command; then
    manage=wogether
    case ":$PATH:" in *":$bin:"*) ;; *) manage=$link ;; esac
fi
[ -z "${SUDO_USER:-}" ] || manage="sudo $manage"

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
username=$(sed -n 's/^WATCH_ADMIN_USERNAME=//p' .env)
printf '\nWogether %s installed in %s\n' "$version" "$directory"
if [ -n "$url" ]; then
    printf 'Server: %s\nAdministration: %s/admin\n' "$url" "$url"
fi
printf 'Administrator username: %s\n' "${username:-admin}"
if [ -n "$generated_password" ] && [ -n "$interactive" ]; then
    printf 'Generated administrator password: %s\n' "$admin_password"
fi
printf 'The private %s/.env file stores the administrator credentials.\n' "$directory"
printf 'Run %s --help to check, update, or remove the server.\n' "$manage"
exit 0
