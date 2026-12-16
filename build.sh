#!/bin/sh
# Build PermTree on Linux / macOS / Git Bash.
#   ./build.sh            # binaries + spk for all arches
#   ./build.sh --no-spk   # local binary only
set -eu

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

# Version: single source of truth is the VERSION file in the repo root.
VERSION="${VERSION:-$(cat VERSION 2>/dev/null | tr -d ' \r\n')}"
[ -n "$VERSION" ] || { echo "cannot determine version (VERSION file missing)" >&2; exit 1; }
GO="${GO:-go}"
ARCHS="${ARCHS:-x86_64 armv8 armv7}"
NO_SPK=0
[ "${1:-}" = "--no-spk" ] && NO_SPK=1

if [ -z "$SKIP_FMT" ]; then
    if command -v gofmt >/dev/null 2>&1; then
        echo "==> gofmt gate"
        fmt_issues="$(gofmt -l main.go internal tools)"
        [ -z "$fmt_issues" ] || { echo "gofmt failed for: $fmt_issues" >&2; exit 1; }
    fi
fi

echo "==> go test ./..."
"$GO" test ./...

echo "==> node tests/shell.test.mjs"
node tests/shell.test.mjs

mkdir -p build
CGO_ENABLED=0 $GO build -trimpath -ldflags "-s -w -X main.version=$VERSION" -o build/permtree .

if [ "$NO_SPK" = "1" ]; then
    echo "built build/permtree"
    exit 0
fi

node tools/make-icons.mjs
mkdir -p dist
$GO build -trimpath -o dist/mkspk ./tools/mkspk

for arch in $ARCHS; do
    case "$arch" in
        x86_64) goarch=amd64; goarm="" ;;
        armv8)  goarch=arm64; goarm="" ;;
        armv7)  goarch=arm;   goarm=7 ;;
        *) echo "unknown arch $arch" >&2; exit 1 ;;
    esac
    work="dist/work/$arch"
    rm -rf "$work"
    mkdir -p "$work/payload/bin" "$work/stage"

    GOOS=linux GOARCH="$goarch" GOARM="$goarm" CGO_ENABLED=0 \
        $GO build -trimpath -ldflags "-s -w -X main.version=$VERSION" -o "$work/payload/bin/permtree" .
    cp LICENSE "$work/payload/LICENSE"
    cp spk/NOTICE.txt "$work/payload/README.txt"

    # ui/: versioned shell filename so caches never serve an old build
    mkdir -p "$work/payload/ui/www"
    cp -R spk/ui/images "$work/payload/ui/images"
    cp spk/ui/api.cgi "$work/payload/ui/api.cgi"
    cp spk/ui/app.js "$work/payload/ui/app-$VERSION.js"
    sed "s/__SHELL_JS__/app-$VERSION.js/" spk/ui/config.tmpl > "$work/payload/ui/config"
    cp -R web/. "$work/payload/ui/www/"
    # sed -i is GNU-only; write to .bak and delete so BSD/macOS also works.
    sed "s/__VERSION__/$VERSION/g" "$work/payload/ui/www/index.html" > "$work/payload/ui/www/index.html.tmp" \
        && mv "$work/payload/ui/www/index.html.tmp" "$work/payload/ui/www/index.html"

    dist/mkspk -inner -in "$work/payload" -out "$work/stage/package.tgz"

    sed -e "s/__VERSION__/$VERSION/" -e "s/__ARCH__/$arch/" -e "s/__MAINTAINER__/PermTree/" \
        spk/INFO.tmpl > "$work/stage/INFO"
    cp -R spk/scripts spk/WIZARD_UIFILES "$work/stage/"
    mkdir -p "$work/stage/conf"
    cp spk/conf/privilege "$work/stage/conf/privilege"
    cp spk/PACKAGE_ICON.PNG spk/PACKAGE_ICON_256.PNG LICENSE "$work/stage/"

    dist/mkspk -in "$work/stage" -out "dist/permtree-$VERSION-$arch.spk"
done

rm -rf dist/work

# Gate: every produced .spk must pass structural verification.
echo "==> verify-spk"
node tests/verify-spk.mjs dist/permtree-*.spk

ls -1 dist/*.spk
