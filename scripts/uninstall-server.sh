#!/bin/sh
set -eu

fail() { printf '%s\n' "$*" >&2; exit 1; }

usage() {
    printf '%s\n' 'Usage: sh uninstall.sh [--keep-data] [--yes]' \
        'Removes the Wogether containers, images, installation directory, and wogether command.' \
        'It deletes the database and TLS certificate volumes unless you pass --keep-data.' \
        'Without a terminal, pass --yes to confirm.'
}

main() {
    keep_data=
    confirmed=
    for option in "$@"; do
        case "$option" in
            --keep-data) keep_data=1 ;;
            --yes|-y) confirmed=1 ;;
            --help|-h) usage; exit 0 ;;
            *) usage >&2; exit 1 ;;
        esac
    done

    self=$(readlink -f "$0")
    directory=${self%/*}
    [ -n "$directory" ] && [ -f "$directory/.wogether-install" ] ||
        fail "${directory:-/} is not a Wogether installation."
    command -v docker >/dev/null 2>&1 || fail 'Docker is required to remove the Wogether containers.'
    docker info >/dev/null 2>&1 || fail 'Cannot reach Docker. Start Docker or run the command with sudo.'

    if [ -z "$confirmed" ]; then
        [ -t 0 ] || fail 'Pass --yes to remove Wogether without a terminal.'
        printf 'This removes Wogether from %s.\n' "$directory"
        if [ -n "$keep_data" ]; then
            printf '%s\n' 'The database and TLS certificate volumes stay in Docker.'
        else
            printf '%s\n' 'It permanently deletes rooms, history, server settings, and TLS certificates.'
        fi
        printf 'Remove Wogether? [y/N]: '
        IFS= read -r answer || answer=
        case "$answer" in
            [yY]|[yY][eE][sS]) ;;
            *) fail 'Nothing was removed.' ;;
        esac
    fi

    lock="$directory/.install.lock"
    mkdir "$lock" 2>/dev/null || fail "An installation is running in $directory."
    trap 'rmdir "$lock" 2>/dev/null || true' EXIT
    trap 'exit 1' HUP INT TERM

    cd "$directory"
    # Older installations have no automatic update to remove.
    "$directory/wogether" --auto-update off >/dev/null 2>&1 || true
    tls=
    grep -Eqs '^WATCH_DOMAIN=.+$' .env && tls=1
    project=
    if [ -f compose.yaml ]; then
        project=$(docker compose --file compose.yaml config | sed -n 's/^name: //p')
        if [ -n "$keep_data" ]; then
            docker compose --file compose.yaml --profile tls down --remove-orphans
        else
            docker compose --file compose.yaml --profile tls down --remove-orphans --volumes
        fi
    fi

    for image in $(docker image ls --format '{{.Repository}}:{{.Tag}}' wogether); do
        docker image rm "$image" >/dev/null || printf 'Kept %s because another container uses it.\n' "$image" >&2
    done
    # Another application on the server may also use the Caddy image.
    if [ -n "$tls" ]; then docker image rm caddy:2-alpine >/dev/null 2>&1 || true; fi

    for link in /usr/local/bin/wogether "${HOME:-/nonexistent}/.local/bin/wogether"; do
        if [ -L "$link" ] && [ "$(readlink "$link")" = "$directory/wogether" ]; then rm -f "$link"; fi
    done
    cd /
    rm -rf -- "$directory"

    printf 'Wogether was removed from %s.\n' "$directory"
    if [ -n "$keep_data" ] && [ -n "$project" ]; then
        volumes=$(docker volume ls --quiet --filter "label=com.docker.compose.project=$project" | paste -s -d ' ' -)
        if [ -n "$volumes" ]; then
            printf 'Kept Docker volumes: %s\n' "$volumes"
            printf 'A new installation in %s uses them again.\nDelete them with: docker volume rm %s\n' \
                "$directory" "$volumes"
        fi
    fi
}

# This script deletes its own directory, so the shell parses everything before running.
main "$@"; exit
