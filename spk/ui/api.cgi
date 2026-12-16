#!/bin/sh
# CGI entry point used by DSM's own web server (no listening port):
#   /webman/3rdparty/permtree/api.cgi  ->  <package>/target/ui/api.cgi
# It execs the package binary in CGI mode.
SELF="$0"
REAL="$SELF"
if command -v readlink >/dev/null 2>&1; then
    REAL="$(readlink -f "$SELF" 2>/dev/null || echo "$SELF")"
fi
DIR="$(cd "$(dirname "$REAL")" && pwd)"
BIN="$DIR/../bin/permtree"
if [ ! -x "$BIN" ]; then
    BIN="/var/packages/permtree/target/bin/permtree"
fi

if [ ! -x "$BIN" ]; then
    printf 'Status: 500 Internal Server Error\r\n'
    printf 'Content-Type: text/plain; charset=utf-8\r\n\r\n'
    printf 'permtree binary not found\n'
    exit 0
fi

exec "$BIN" -cgi
