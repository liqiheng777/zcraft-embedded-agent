#!/bin/bash
# Full test run: unit tests + end-to-end tests (Electron under Xvfb against the mock LLM).
#
#   bash scripts/run-tests.sh [log-dir]          # default log dir: test-logs/  (E2E_ONLY=1 skips unit tests)
#
# Requirements (Linux): Node.js 20+, `npm ci` in app/, xvfb-run. Optional tools enable more tests
# (arm-none-eabi-gcc, qemu-system-arm, 7z, sdcc, socat, sigrok-cli); tests that need a missing tool are skipped.
# The mock LLM (test/mock-llm.js, port 8100) is started automatically. No network access and no API key needed.
find /tmp -maxdepth 1 \( -name 'zc-*' -o -name 'zcraft-ud-*' \) -mmin +60 -exec rm -rf {} + 2>/dev/null || true
set -u
cd "$(dirname "$0")/.."
L=${1:-test-logs}
mkdir -p "$L" && L=$(cd "$L" && pwd)
mkdir -p "$L"
if [ -z "${E2E_ONLY:-}" ]; then
  node --test --test-concurrency=1 test/*.test.js > "$L/unit.log" 2>&1
  echo "unit exit $? $(grep -E '^# (tests|pass|fail|skipped)' "$L/unit.log" | tr '\n' ' ')" > "$L/summary.txt"
else : > "$L/summary.txt"; fi
cd app
for t in ../test/e2e*.js; do
  f=$(basename "$t" .js)
  P=$PATH
  pgrep -f test/mock-llm.js >/dev/null || { (setsid nohup node ../test/mock-llm.js >/tmp/mock-llm.out 2>&1 &); sleep 1; }
  # e2e-batch4 / batch5 use a fake pyocd from test/fixtures/fakebin
  { [ "$f" = e2e-batch4 ] || [ "$f" = e2e-batch5 ]; } && P=$(cd ../test/fixtures/fakebin && pwd):$PATH
  PATH=$P timeout 500 xvfb-run -a npx electron --no-sandbox "../test/$f.js" > "$L/$f.log" 2>&1
  RC=$?
  NF=$(grep -c '^\[e2e\] FAIL' "$L/$f.log")
  echo "$f exit $RC $(grep -E '结果 ' "$L/$f.log" | tail -1)$([ "$NF" -gt 0 ] && echo " !! FAIL $NF: $(grep '^\[e2e\] FAIL' "$L/$f.log" | head -3 | sed 's/^\[e2e\] FAIL //' | tr '\n' '; ')")" >> "$L/summary.txt"
done
echo DONE >> "$L/summary.txt"
cat "$L/summary.txt"
