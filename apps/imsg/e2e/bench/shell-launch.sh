#!/usr/bin/env bash
# Times 20 cold launches of the release Mac shell on made-up data and checks that no launch
# makes an upfront /api/health request.
# Usage (from apps/imsg):
#   bash e2e/bench/shell-launch.sh <path-to-release-imsg-desktop> [count=20]
# Requires:
#   - `bun run fixture:build` done once
#   - release imsg-desktop built with branch dev config pointing at http://127.0.0.1:8472
#   - Hold /tmp/auf-heavy.lock, load < 25, and an idle Mac for scored numbers.
set -euo pipefail

BIN="${1:?usage: shell-launch.sh <path-to-imsg-desktop> [launches=20]}"
COUNT="${2:-20}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMSG_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
PROXY_SCRIPT="/Users/mimen/.t3/scratch/opus-token-burn/comma-instant/evidence/proxy.ts"

[ -x "$BIN" ] || { printf 'missing executable: %s\n' "$BIN" >&2; exit 1; }
[ -f "$IMSG_ROOT/e2e/fixture/dist/index.html" ] || { printf 'run bun run fixture:build first\n' >&2; exit 1; }

FIX_PID=""
PROXY_PID=""
APP_PID=""
TMP_LOG="$(mktemp /tmp/comma-shell-launch.XXXXXX)"
cleanup() {
  [ -n "$APP_PID" ] && kill "$APP_PID" 2>/dev/null || true
  [ -n "$PROXY_PID" ] && kill "$PROXY_PID" 2>/dev/null || true
  [ -n "$FIX_PID" ] && kill "$FIX_PID" 2>/dev/null || true
  wait "$APP_PID" "$PROXY_PID" "$FIX_PID" 2>/dev/null || true
  rm -f "$TMP_LOG"
}
trap cleanup EXIT

(cd "$IMSG_ROOT" && IMSG_FIXTURE_PORT=8471 FIXTURE_BACKLOG=300 bun --no-env-file e2e/fixture/start.ts) >"$TMP_LOG" 2>&1 &
FIX_PID=$!

if [ -f "$PROXY_SCRIPT" ]; then
  bun "$PROXY_SCRIPT" >/dev/null 2>&1 &
  PROXY_PID=$!
else
  # Inline fallback proxy if the external evidence folder is absent.
  bun -e '
const up = "http://127.0.0.1:8471"; const marks: Array<Record<string, unknown>> = [];
const inject = `<script>(function(){var f=0;function t(){if(!f){f=1;fetch("/__probe?k=page&n="+Math.round(performance.now()))}var r=document.querySelector("[data-testid=\"conversation-row\"]");if(r&&Object.keys(r).some(function(k){return k.indexOf("__reactProps")===0})){fetch("/__probe?k=list&n="+Math.round(performance.now())+"&native="+(!!window.__IMSG_NATIVE_SHELL__));return}requestAnimationFrame(t)}t()})()</script>`;
Bun.serve({ hostname: "127.0.0.1", port: 8472, async fetch(r) { const u = new URL(r.url); if (u.pathname === "/__marks") return Response.json(marks.splice(0)); if (u.pathname === "/__probe") { marks.push({ at: Date.now(), k: u.searchParams.get("k"), n: Number(u.searchParams.get("n")), native: u.searchParams.get("native") }); return new Response("ok"); } if (u.pathname === "/api/health") marks.push({ at: Date.now(), k: "health" }); const res = await fetch(up + u.pathname + u.search, { method: r.method, headers: { "content-type": r.headers.get("content-type") ?? "", accept: r.headers.get("accept") ?? "" }, body: r.method === "GET" || r.method === "HEAD" ? undefined : await r.arrayBuffer() }); if ((res.headers.get("content-type") ?? "").includes("text/html")) return new Response((await res.text()).replace("<head>", "<head>" + inject), { status: res.status, headers: { "content-type": "text/html", "cache-control": "no-store" } }); const h = new Headers(res.headers); h.delete("content-encoding"); h.delete("content-length"); return new Response(res.body, { status: res.status, headers: h }); } });
' >/dev/null 2>&1 &
  PROXY_PID=$!
fi

for _ in $(seq 1 40); do
  curl -sf -m 1 -o /dev/null http://127.0.0.1:8472/api/health && break
  sleep 0.25
done
# Drain the readiness health check before timing launches.
curl -sf http://127.0.0.1:8472/__marks >/dev/null

# Warm localStorage snapshot once (and let all pages + WKWebView localStorage flush settle)
# so returning cold launches match real usage.
"$BIN" >/dev/null 2>&1 &
APP_PID=$!
for _ in $(seq 1 60); do
  m="$(curl -sf http://127.0.0.1:8472/__marks || echo '[]')"
  case "$m" in *'"list"'*) break ;; esac
  sleep 0.15
done
sleep 2.5
kill "$APP_PID" 2>/dev/null || true
wait "$APP_PID" 2>/dev/null || true
APP_PID=""
sleep 0.5

LOAD_BEFORE="$(uptime)"
printf 'Load before: %s\n' "$LOAD_BEFORE"

RESULTS_JSONL="$(mktemp /tmp/comma-shell-results.XXXXXX)"
trap 'cleanup; rm -f "$RESULTS_JSONL"' EXIT

for i in $(seq 1 "$COUNT"); do
  curl -sf http://127.0.0.1:8472/__marks >/dev/null
  t0="$(perl -MTime::HiRes=time -e 'printf "%d", time*1000')"
  "$BIN" >/dev/null 2>&1 &
  APP_PID=$!
  health_seen=0
  page_ms="-1"
  list_ms="-1"
  nav_ms="-1"
  for _ in $(seq 1 80); do
    m="$(curl -sf http://127.0.0.1:8472/__marks || echo '[]')"
    if [ "$m" != "[]" ]; then
      parsed="$(T0="$t0" M="$m" bun -e '
        const t0 = Number(process.env.T0);
        const items = JSON.parse(process.env.M!);
        let h = 0, p = -1, l = -1, n = -1;
        for (const x of items) {
          if (x.k === "health") h = 1;
          if (x.k === "page") p = x.at - t0;
          if (x.k === "list") { l = x.at - t0; n = x.n; }
        }
        console.log(`${h} ${p} ${l} ${n}`);
      ')"
      read -r h p l n <<<"$parsed"
      [ "$h" -eq 1 ] && health_seen=1
      [ "$p" -ge 0 ] && page_ms="$p"
      if [ "$l" -ge 0 ]; then
        list_ms="$l"
        nav_ms="$n"
        break
      fi
    fi
    sleep 0.1
  done
  kill "$APP_PID" 2>/dev/null || true
  wait "$APP_PID" 2>/dev/null || true
  APP_PID=""
  printf '{"run":%d,"health":%d,"pageMs":%d,"listMs":%d,"sinceNavMs":%d}\n' "$i" "$health_seen" "$page_ms" "$list_ms" "$nav_ms" >>"$RESULTS_JSONL"
  printf 'run %2d  health=%d  page=%4dms  list=%4dms  sinceNav=%4dms\n' "$i" "$health_seen" "$page_ms" "$list_ms" "$nav_ms"
  sleep 0.4
done

LOAD_AFTER="$(uptime)"
printf 'Load after:  %s\n' "$LOAD_AFTER"

bun -e '
import { readFileSync } from "node:fs";
const rows = readFileSync(process.argv[1], "utf8").trim().split("\n").map((l) => JSON.parse(l));
const pct = (arr: number[], p: number) => {
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1);
  return s[idx];
};
const list = rows.map((r) => r.listMs).filter((x) => x >= 0);
const nav = rows.map((r) => r.sinceNavMs).filter((x) => x >= 0);
const page = rows.map((r) => r.pageMs).filter((x) => x >= 0);
const health = rows.reduce((sum, r) => sum + r.health, 0);
console.log(`\nSummary (n=${rows.length}, completed=${list.length}, healthChecks=${health}):`);
console.log(`  page:     p50=${pct(page, 50)}ms  p75=${pct(page, 75)}ms  max=${Math.max(...page)}ms`);
console.log(`  list:     p50=${pct(list, 50)}ms  p75=${pct(list, 75)}ms  max=${Math.max(...list)}ms  (target <= 1000ms p75)`);
console.log(`  sinceNav: p50=${pct(nav, 50)}ms  p75=${pct(nav, 75)}ms  max=${Math.max(...nav)}ms  (target <= 150ms p75)`);
' "$RESULTS_JSONL"
