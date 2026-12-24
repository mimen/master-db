#!/usr/bin/env bash
# Publishes the self-removing replacement service worker into a live web dist directory
# and refreshes its .br and .gz siblings so precompressedStatic never serves the old worker.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST_DIR="${1:-$SCRIPT_DIR/../client/dist}"
SOURCE="$SCRIPT_DIR/sw-uninstall.js"

[ -f "$SOURCE" ] || { printf 'missing replacement worker: %s\n' "$SOURCE" >&2; exit 1; }
[ -d "$DIST_DIR" ] || { printf 'missing dist directory: %s\n' "$DIST_DIR" >&2; exit 1; }

TMP_SW="$DIST_DIR/.sw.js.tmp.$$"
TMP_BR="$DIST_DIR/.sw.js.br.tmp.$$"
TMP_GZ="$DIST_DIR/.sw.js.gz.tmp.$$"
cleanup() {
  rm -f "$TMP_SW" "$TMP_BR" "$TMP_GZ"
}
trap cleanup EXIT

cp "$SOURCE" "$TMP_SW"
bun -e '
import { brotliCompressSync, constants } from "node:zlib";
const [src, brOut, gzOut] = process.argv.slice(1);
const bytes = await Bun.file(src).bytes();
await Bun.write(brOut, brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY } }));
await Bun.write(gzOut, Bun.gzipSync(bytes, { level: 9 }));
' "$TMP_SW" "$TMP_BR" "$TMP_GZ"

mv "$TMP_BR" "$DIST_DIR/sw.js.br"
mv "$TMP_GZ" "$DIST_DIR/sw.js.gz"
mv "$TMP_SW" "$DIST_DIR/sw.js"
printf 'Published self-removing service worker to %s/sw.js (+ .br, .gz)\n' "$DIST_DIR"
