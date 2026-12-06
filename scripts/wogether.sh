#!/bin/sh
set -eu
umask 077

version='__WOGETHER_VERSION__'
architecture='__WOGETHER_ARCH__'
repository='__WOGETHER_REPOSITORY__'

fail() { printf '%s\n' "$*" >&2; exit 1; }

usage() {
    printf '%s\n' "Wogether $version for Linux $architecture" \
        'Usage: wogether COMMAND' \
        '  --status                      Show the containers, server address, and health' \
        '  --update [vMAJOR.MINOR.PATCH] Install the latest or the given release' \
        '  --restart                     Recreate the containers and apply .env changes' \
        '  --logs                        Follow the container logs' \
        '  --uninstall [--keep-data] [--yes]' \
        '                                Remove Wogether, its images, and its data' \
        '  --version                     Show the installed version'
}

env_value() { sed -n "s/^$1=//p" .env; }

compose() {
    if grep -Eq '^WATCH_DOMAIN=.+$' .env; then
        docker compose --file compose.yaml --env-file .env --profile tls "$@"
    else
        docker compose --file compose.yaml --env-file .env "$@"
    fi
}

use_installation() {
    [ -f "$directory/compose.yaml" ] && [ -f "$directory/.env" ] ||
        fail "$directory does not contain a Wogether installation."
    command -v docker >/dev/null 2>&1 || fail 'Docker is not installed.'
    docker info >/dev/null 2>&1 || fail 'Cannot reach Docker. Start Docker or run the command with sudo.'
    cd "$directory"
}

status() {
    use_installation
    url=$(env_value WATCH_PUBLIC_URL)
    printf 'Wogether %s for Linux %s\nDirectory: %s\n' "$version" "$architecture" "$directory"
    [ -z "$url" ] || printf 'Server: %s\nAdministration: %s/admin\n' "$url" "$url"
    printf '\n'
    compose ps --all
    printf '\n'
    container=$(compose ps --quiet watch)
    health=stopped
    if [ -n "$container" ]; then
        health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container")
    fi
    printf 'Service: %s\n' "$health"
    healthy=
    [ "$health" = healthy ] && healthy=1
    if [ -n "$url" ] && command -v curl >/dev/null 2>&1; then
        if curl -fsS --max-time 10 --output /dev/null "$url/up"; then
            printf 'Server address: reachable\n'
        else
            printf 'Server address: not reachable. Check DNS, the firewall, and wogether --logs.\n'
            healthy=
        fi
    fi
    [ -n "$healthy" ]
}

restart() {
    use_installation
    if ! compose up --no-build --force-recreate --wait --wait-timeout 180; then
        compose ps --all
        compose logs --no-color --tail 30
        exit 1
    fi
    printf 'Wogether restarted.\n'
}

update() {
    target=${1:-}
    if [ -n "$target" ]; then
        printf '%s\n' "$target" | LC_ALL=C grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' ||
            fail 'Use a release version such as v0.2.3.'
    fi
    command -v curl >/dev/null 2>&1 || fail 'Install curl first.'
    command -v sha256sum >/dev/null 2>&1 || fail 'Install sha256sum first.'
    releases="https://github.com/$repository/releases"
    if [ -z "$target" ]; then
        latest=$(curl -fsSL --output /dev/null --write-out '%{url_effective}' "$releases/latest") ||
            fail 'Could not reach GitHub Releases.'
        target=${latest##*/}
        printf '%s\n' "$target" | LC_ALL=C grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' ||
            fail "No published release was found in $releases."
        if [ "$target" = "$version" ]; then
            printf 'Wogether %s is the latest release.\n' "$version"
            return
        fi
    fi

    package="wogether-server-$target-linux-$architecture.run"
    downloads=$(mktemp -d)
    trap 'rm -rf "$downloads"' EXIT
    trap 'exit 1' HUP INT TERM
    printf 'Downloading Wogether %s...\n' "$target"
    curl -fL --progress-bar --output "$downloads/$package" "$releases/download/$target/$package" ||
        fail "Could not download $package."
    curl -fsSL --output "$downloads/SHA256SUMS" "$releases/download/$target/SHA256SUMS" ||
        fail 'Could not download SHA256SUMS.'
    expected=$(awk -v name="$package" '$2 == name { print $1 }' "$downloads/SHA256SUMS")
    actual=$(sha256sum "$downloads/$package" | awk '{ print $1 }')
    [ -n "$expected" ] && [ "$actual" = "$expected" ] || fail "$package does not match SHA256SUMS."
    sh "$downloads/$package" --directory "$directory"
}

main() {
    self=$(readlink -f "$0")
    directory=${self%/*}
    command=${1:-}
    [ "$#" -eq 0 ] || shift
    case "$command" in
        --status) [ "$#" -eq 0 ] || fail 'Usage: wogether --status'; status ;;
        --update) [ "$#" -le 1 ] || fail 'Usage: wogether --update [vMAJOR.MINOR.PATCH]'; update "$@" ;;
        --restart) [ "$#" -eq 0 ] || fail 'Usage: wogether --restart'; restart ;;
        --logs) [ "$#" -eq 0 ] || fail 'Usage: wogether --logs'; use_installation; compose logs --follow --tail 100 ;;
        --uninstall) exec sh "$directory/uninstall.sh" "$@" ;;
        --version) printf 'Wogether %s for Linux %s\n' "$version" "$architecture" ;;
        --help|-h|'') usage ;;
        *) usage >&2; exit 1 ;;
    esac
}

# The installer replaces this file during --update, so the shell parses everything before running.
main "$@"; exit
