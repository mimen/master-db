#!/usr/bin/env bash
# Builds a complete production web release in a sibling staging directory.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLIENT_DIR="$(cd "$SCRIPT_DIR/../client" && pwd)"
SOURCE_SHA="${1:-}"
STAGING_DIR="${2:-$CLIENT_DIR/.dist-staging-${SOURCE_SHA}.$$}"

fail() { printf 'web release build: %s\n' "$*" >&2; exit 1; }
[[ "$SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]] || fail "source SHA must be a full lowercase Git SHA"
case "$STAGING_DIR" in "$CLIENT_DIR"/.dist-staging-*) ;; *) fail "staging directory must be a client sibling named .dist-staging-*" ;; esac
[ ! -e "$STAGING_DIR" ] || fail "staging directory already exists: $STAGING_DIR"

BUILD_LOG="$(mktemp)"
BUILD_PID=""
cleanup() {
  local status=$?
  if [ -n "$BUILD_PID" ] && kill -0 "$BUILD_PID" 2>/dev/null; then
    kill "$BUILD_PID" 2>/dev/null || true
  fi
  rm -f "$BUILD_LOG"
  if [ "$status" -ne 0 ]; then rm -rf "$STAGING_DIR"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cd "$CLIENT_DIR"
bun scripts/validate-public-env.ts
EXPO_PUBLIC_IMSG_RELEASE_ENVIRONMENT=production \
EXPO_PUBLIC_IMSG_RELEASE_BRANCH= \
EXPO_PUBLIC_IMSG_WEB_SHA="$SOURCE_SHA" \
  bun x expo export --platform web --clear --output-dir "$STAGING_DIR" >"$BUILD_LOG" 2>&1 &
BUILD_PID=$!

DONE=0
LAST_SIG=""
for _ in $(seq 1 72); do
  if ! kill -0 "$BUILD_PID" 2>/dev/null; then
    wait "$BUILD_PID" || { cat "$BUILD_LOG"; fail "Expo export failed"; }
    BUILD_PID=""
    DONE=1
    break
  fi
  if [ -f "$STAGING_DIR/index.html" ] \
    && compgen -G "$STAGING_DIR/_expo/static/js/web/entry-*.js" >/dev/null \
    && /usr/bin/grep -F "Exported:" "$BUILD_LOG" >/dev/null 2>&1; then
    CUR_SIG="$(find "$STAGING_DIR" -type f -exec stat -f '%z %m %N' {} + 2>/dev/null | LC_ALL=C sort || find "$STAGING_DIR" -type f -printf '%s %T@ %p\n' 2>/dev/null | LC_ALL=C sort)"
    if [ -n "$LAST_SIG" ] && [ "$CUR_SIG" = "$LAST_SIG" ]; then
      DONE=1
      break
    fi
    LAST_SIG="$CUR_SIG"
  fi
  sleep 5
done

if [ -n "$BUILD_PID" ]; then
  if ! kill -0 "$BUILD_PID" 2>/dev/null; then
    wait "$BUILD_PID" || { cat "$BUILD_LOG"; fail "Expo export failed"; }
    BUILD_PID=""
    DONE=1
  elif [ "$DONE" -eq 1 ]; then
    printf 'Expo export completed its files; stopping the hung exporter\n'
    pkill -TERM -P "$BUILD_PID" 2>/dev/null || true
    kill "$BUILD_PID" 2>/dev/null || true
    wait "$BUILD_PID" 2>/dev/null || true
    BUILD_PID=""
  else
    pkill -TERM -P "$BUILD_PID" 2>/dev/null || true
    kill "$BUILD_PID" 2>/dev/null || true
    wait "$BUILD_PID" 2>/dev/null || true
    BUILD_PID=""
  fi
fi
[ "$DONE" -eq 1 ] || { cat "$BUILD_LOG"; fail "Expo export did not finish in time"; }

EXPO_PUBLIC_IMSG_RELEASE_ENVIRONMENT=production \
EXPO_PUBLIC_IMSG_WEB_SHA="$SOURCE_SHA" \
  bun scripts/post-export.ts "$STAGING_DIR"
bun ../scripts/precompress.ts "$STAGING_DIR"
(
  cd "$STAGING_DIR"
  find _expo/static -type f -print | LC_ALL=C sort > .comma-assets
)
[ -s "$STAGING_DIR/.comma-assets" ] || fail "release contains no static entry assets"
[ -f "$STAGING_DIR/index.html" ] || fail "release contains no index.html"
[ -f "$STAGING_DIR/index.html.br" ] && [ -f "$STAGING_DIR/index.html.gz" ] || fail "release index is not precompressed"
[ -f "$STAGING_DIR/sw.js" ] && [ -f "$STAGING_DIR/sw.js.br" ] && [ -f "$STAGING_DIR/sw.js.gz" ] \
  || fail "release is missing precompressed service worker"
/usr/bin/grep -F "<meta name=\"comma-web-sha\" content=\"$SOURCE_SHA\"/>" "$STAGING_DIR/index.html" >/dev/null \
  || fail "release index does not embed source SHA"
ENTRY_ASSET="$(find "$STAGING_DIR/_expo/static/js/web" -type f -name 'entry-*.js' -print -quit)"
[ -n "$ENTRY_ASSET" ] || fail "release contains no JavaScript entry asset"
/usr/bin/grep -F "$SOURCE_SHA" "$ENTRY_ASSET" >/dev/null \
  || fail "release entry asset does not embed source SHA"
printf 'Built staged web release %s at %s\n' "$SOURCE_SHA" "$STAGING_DIR"
