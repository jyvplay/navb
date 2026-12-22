#!/bin/bash
# Paced, resumable rebuild of the bounded ~1 km² excerpts listed in docs/excerpts-pending.json.
#
# Why paced: api.openstreetmap.org enforces a per-IP download quota (measured session 7: ~250 MB burst
# ≈ 84 excerpts, then HTTP 429 + Retry-After and roughly one 3 MB excerpt per 20-30 s). Two parallel
# workers exhausted it and gained nothing. ONE worker, one bounded call per excerpt, back off on failure.
# Never point this at statewide extracts (AGENTS.md).
#
#   bash scripts/rebuild-excerpts-paced.sh            # all pending, up to 3 passes
#   MAX=60 bash scripts/rebuild-excerpts-paced.sh     # stop after 60 successful excerpts
# Afterwards run the pack pipeline:
#   npx tsx scripts/pack-field-data.ts && npx tsx scripts/pack-shard-containers.ts --verify &&
#   npx tsx scripts/test-neighborhood-routes.ts && npx tsx scripts/prune-unroutable-shards.ts &&
#   npx tsx scripts/shard-container-receipt.ts && node --import tsx scripts/sync-asset-availability.mjs &&
#   node scripts/ledger-snapshot.mjs && node scripts/audit-assets.mjs --write
cd "$(dirname "$0")/.." || exit 1
LOG=${LOG:-/tmp/rebuild-excerpts.log}; MAX=${MAX:-100000}; done_n=0
slugs=$(node -e "console.log(require('./docs/excerpts-pending.json').items.map(i=>i.slug).join(' '))")
for pass in 1 2 3; do
  missing=0
  for slug in $slugs; do
    if [ -f "data/neighborhoods/$slug-center.json" ] || [ -f "data/neighborhoods/$slug-center.wnz" ]; then continue; fi
    [ "$done_n" -ge "$MAX" ] && { echo "MAX reached" >> "$LOG"; exit 0; }
    missing=$((missing+1))
    out=$(python3 scripts/build-neighborhoods.py "$slug" 2>&1)
    echo "p$pass $out" >> "$LOG"
    if echo "$out" | grep -q "NOT IMPORTED"; then sleep 60; else done_n=$((done_n+1)); sleep 5; fi
  done
  echo "pass $pass done; missing at start of pass: $missing" >> "$LOG"
  [ "$missing" = "0" ] && break
done
echo ALLDONE >> "$LOG"
