#!/usr/bin/env bash
# The invented projects of the calculator (ADR-0079) against one model of the Hetzner Inference API. Asks for the token without showing it, keeps it in the
# environment of this run only, tries three practice calls first, then asks the 81 calls once per level of reasoning effort.
# Usage: packages/bench/calculate-hetzner.sh [model] [effort ...]     default: zai-org/GLM-5.3 low high
# A run that broke off goes on where it stopped when this is started again on the same day.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then . "${NVM_DIR:-$HOME/.nvm}/nvm.sh"; nvm use 24 >/dev/null; fi

model="${1:-zai-org/GLM-5.3}"
[ "$#" -gt 0 ] && shift
[ "$#" -gt 0 ] || set -- low high
url="${MARIE_BENCH_URL:-https://inference.hetzner.com/v1}"
results="${MARIE_BENCH_RESULTS:-docs/spikes/0048-calculator-benchmark-results}"
name="$(basename "$model" | tr '[:upper:]' '[:lower:]')"

if [ -z "${MARIE_BENCH_TOKEN:-}" ]; then
  read -r -s -p "Hetzner Inference token (stays hidden): " MARIE_BENCH_TOKEN
  echo
fi
export MARIE_BENCH_TOKEN

pnpm --silent exec tsc -b packages/bench
calculate() { node packages/bench/dist/src/calculate/cli.js --base-url "$url" --model "$model" "$@" >/dev/null; }

echo "Trying three practice calls at $url ..."
calculate --practice --setting A --set 1 --effort "$1" --parallel 3
for effort in "$@"; do
  echo "$model, reasoning effort $effort: 81 calls ..."
  calculate --effort "$effort" --parallel 4 --out "$results/$name-$effort-prompt4.json"
done
echo "Done. The answers and reports are in $results."
