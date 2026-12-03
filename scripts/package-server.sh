#!/bin/sh
set -eu

version=${1:?Usage: package-server.sh vMAJOR.MINOR.PATCH amd64|arm64 output-directory}
architecture=${2:?Supply amd64 or arm64}
output=${3:?Supply an output directory}
printf '%s\n' "$version" | LC_ALL=C grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || {
    printf '%s\n' 'Use a release version such as v0.1.0.' >&2
    exit 1
}
case "$architecture" in amd64|arm64) ;; *) exit 1 ;; esac

cd "$(dirname "$0")/.."
mkdir -p "$output"
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
trap 'exit 1' HUP INT TERM

image="wogether:$version"
[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" = "linux/$architecture" ]
docker image save --output "$staging/wogether-image.tar" "$image"
awk -v image="$image" '
    $0 == "    build: ." {
        print "    image: " image
        print "    pull_policy: never"
        replaced = 1
        next
    }
    { print }
    END { if (!replaced) exit 1 }
' docker-compose.yml > "$staging/compose.yaml"
cp docker/Caddyfile "$staging/Caddyfile"

package="$staging/wogether-server-$version-linux-$architecture.run"
sed -e "s/__WOGETHER_VERSION__/$version/g" -e "s/__WOGETHER_ARCH__/$architecture/g" \
    scripts/install-server.sh > "$package"
printf '__WOGETHER_PAYLOAD__\n' >> "$package"
tar -czf - -C "$staging" compose.yaml Caddyfile wogether-image.tar >> "$package"
chmod 755 "$package"
mv "$package" "$output/"
