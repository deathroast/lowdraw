#!/bin/bash
# Runs every game in every structure with bots; prints failures and a summary.
cd "$(dirname "$0")/.."
export SHOWDOWN_MS=2 FOLD_MS=2
games=$(node -e "console.log(Object.keys(require('./engine').GAMES).join(' '))")
pass=0; fail=0; port=4100
run() { set -- $1 $2 $3 $4; local g=$1 s=$2; PORT=$3 timeout 90 node test/bots.js 6 40 $g $s 2>&1 | grep -E "errors=" || { echo "$g $s TIMEOUT/CRASH"; PORT=$(( $3 + 1000 )) timeout 90 node test/bots.js 6 40 $g $s 2>&1 | tail -15; }; }
for gm in $games; do for st in limit pot no; do
  port=$((port+1)); out=$(run $gm $st $port)
  if echo "$out" | grep -q "errors=0"; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL: $out"; fi
done; done
echo "matrix: $pass passed, $fail failed"
