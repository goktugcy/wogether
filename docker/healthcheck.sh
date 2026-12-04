#!/bin/sh
set -eu

authority=${APP_URL#*://}
authority=${authority%%/*}
exec curl --noproxy '*' -fsS --header "Host: $authority" \
    "http://127.0.0.1:${SERVER_PORT:-8000}/api/watch" >/dev/null
