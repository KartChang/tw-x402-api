#!/usr/bin/env bash
# Daily refresh of the company registry copy: download -> rebuild -> sanity checks -> deploy -> verify.
# Idempotent (a full reload every time; unchanged files are neither rewritten nor re-uploaded by wrangler).
# Usage:  bash scripts/refresh.sh            (from anywhere)
#         DRY_RUN=1 bash scripts/refresh.sh  (build + checks, no deploy)
# Needs: node, curl, unzip, and a wrangler login (CLOUDFLARE_API_TOKEN or `wrangler login`) for the deploy step.
set -euo pipefail
cd "$(dirname "$0")/.."
LOG=data-build/refresh.log
mkdir -p data-build
exec > >(tee -a "$LOG") 2>&1
echo "=== refresh $(date -Is) ==="

PREV_ROWS=0
[ -f public/_d/meta.json ] && PREV_ROWS=$(node -e 'console.log(JSON.parse(require("fs").readFileSync("public/_d/meta.json","utf8")).rows)')

node --max-old-space-size=4096 scripts/build-data.mjs --download | tee data-build/last-build.json
NEW_ROWS=$(node -e 'console.log(JSON.parse(require("fs").readFileSync("public/_d/meta.json","utf8")).rows)')
ASOF=$(node -e 'console.log(JSON.parse(require("fs").readFileSync("public/_d/meta.json","utf8")).asOf)')
echo "rows: $PREV_ROWS -> $NEW_ROWS, as-of $ASOF"

# Refuse a suspicious file (truncated download, format change): must stay within 90%..115% of the previous build.
if [ "$PREV_ROWS" -gt 0 ]; then
  node -e '
    const [p, n] = [Number(process.argv[1]), Number(process.argv[2])];
    if (n < p * 0.9 || n > p * 1.15) { console.error(`ABORT: row count moved from ${p} to ${n} (outside -10%/+15%)`); process.exit(1); }
  ' "$PREV_ROWS" "$NEW_ROWS"
fi
node tests/audit.mjs data

if [ "${DRY_RUN:-0}" = "1" ]; then echo "DRY_RUN: skipping deploy"; exit 0; fi
npx wrangler deploy
sleep 5
URL=${URL:-https://tw-x402-api.cashmaker.workers.dev}
HEALTH=$(curl -fsS "$URL/health")
echo "health: $HEALTH"
echo "$HEALTH" | node -e 'const h=JSON.parse(require("fs").readFileSync(0,"utf8")); if(!h.selfTest||h.dataset?.asOf!==process.argv[1]){console.error("ABORT: deployed dataset does not match the build (as-of "+h.dataset?.asOf+")");process.exit(1)}' "$ASOF"
echo "=== refresh OK, live data as-of $ASOF ==="
