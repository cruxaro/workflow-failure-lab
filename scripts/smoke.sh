#!/usr/bin/env bash
set -euo pipefail

archive=${1:?provide an archive}
commit=${2:?provide the full commit}
checkout=$(mktemp -d)
server=
cleanup() {
  if [[ -n "$server" ]]; then kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  find "$checkout" -depth -delete
}
trap cleanup EXIT
tar -xzf "$archive" -C "$checkout"
expected=$(basename "$archive" .tar.gz)
binary="$checkout/$expected/wflab"
scenario="$checkout/$expected/reservation.json"
workspace="$checkout/workspace"

case "$(uname -s):$(uname -m)" in
  Darwin:arm64) os=darwin; arch=arm64 ;;
  Linux:x86_64) os=linux; arch=amd64 ;;
  *) echo "Unsupported native test host" >&2; exit 2 ;;
esac

"$binary" version | jq -e --arg commit "$commit" --arg os "$os" --arg arch "$arch" '
  .commit == $commit and .version == "0.2.0" and .os == $os and .arch == $arch and
  .go == "go1.27.5" and .sqlite == "3.54.1" and
  .sqliteSourceId == "2026-10-16 14:45:20 555e07ef33f69a0957d24d8e555b702464a131d6f1607f4c3c1e4551e8e6ca76"
'
"$binary" serve --workspace "$workspace" --port 0 > "$checkout/url" &
server=$!
for _ in {1..50}; do
  [[ -s "$checkout/url" ]] && break
  sleep .1
done
url=$(cat "$checkout/url")
[[ "$url" == http://127.0.0.1:* ]]
curl -qfsS "$url/" > "$checkout/index.html"
grep -F '<title>Workflow Failure Lab</title>' "$checkout/index.html"
curl -qfsS "$url/api/scenarios" | jq -e 'length == 0'
curl -qfsS "$url/api/runs" | jq -e 'length == 0'
"$binary" validate "$scenario" | jq -e '.valid and .steps == 2'
first=$("$binary" run --workspace "$workspace" "$scenario" | jq -er 'select(.outcome.status == "succeeded" and .attempts == 3).id')
jq '.steps[0].policy = "idempotent"' "$scenario" > "$checkout/idempotent.json"
second=$("$binary" run --workspace "$workspace" "$checkout/idempotent.json" | jq -er 'select(.outcome.status == "succeeded").id')
"$binary" list --workspace "$workspace" | jq -e 'length == 2'
"$binary" inspect --workspace "$workspace" --recording "$first" > "$checkout/recording.json"
"$binary" compare --workspace "$workspace" "$first" "$second" |
  jq -e '(.leftReceipts | length) == 3 and (.rightReceipts | length) == 2 and .settings[0].path == "scenario.steps[0].policy"'
"$binary" replay "$checkout/recording.json" | jq -e '.verified'
status=0
"$binary" campaign --trials 2 --seed 42 --output "$checkout/witness" "$scenario" >"$checkout/report.json" || status=$?
test "$status" = 5
jq -e '.verdict == "violated" and .finding.receiptSeqs == [1,2]' "$checkout/report.json"
"$binary" replay "$checkout/witness/recording.json" | jq -e '.verified'
"$binary" check "$checkout/idempotent.json" | jq -e '.verdict == "passed"'
