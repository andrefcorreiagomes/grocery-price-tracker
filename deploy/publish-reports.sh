#!/bin/bash
# Run on the server every few minutes: when a visitor has sent a new report,
# write the page of reports and publish it to the private notes repository, on a
# branch of its own (visitor-reports), where it can be read at any time.
#
# With no new report it stops at once and contacts nobody. The branch always
# holds ONE commit, replaced each time: the visitors' words leave no history
# there, and a report deleted from the file leaves the page too. It goes in
# without touching the repository's files, so it never meets the nightly's own
# publishing (publish-nightly.sh). Never touches the branch main.

PROJECT="${PROJECT:-$(cd "$(dirname "$0")/.." && pwd)}"
NOTES="${NOTES:-$HOME/poupa-facil-private}"
cd "$PROJECT" || exit 0
FILE="${ERROR_REPORTS_FILE:-user-reports/error-reports.jsonl}"
STAMP="${STAMP:-logs/visitor-reports-published}"
[ -f "$FILE" ] || exit 0
[ ! -e "$STAMP" ] || [ "$FILE" -nt "$STAMP" ] || exit 0

mkdir -p logs
exec >>"logs/publish-reports-$(date +%Y-%m).log" 2>&1
PAGE=$(mktemp)
trap 'rm -f "$PAGE" "$STAMP.new"' EXIT
# Before reading: a report that arrives meanwhile is newer, and goes next time.
touch "$STAMP.new"
if ! npm run -s reports:errors -- --page > "$PAGE" || [ ! -s "$PAGE" ]; then
  echo "$(date '+%F %T') the page could not be written"
  exit 1
fi
blob=$(git -C "$NOTES" hash-object -w --stdin < "$PAGE") &&
  tree=$(printf '100644 blob %s\tREADME.md\n' "$blob" | git -C "$NOTES" mktree) &&
  commit=$(git -C "$NOTES" commit-tree "$tree" -m "reports from visitors") &&
  timeout 1m git -C "$NOTES" push -q origin "+$commit:refs/heads/visitor-reports" &&
  mv "$STAMP.new" "$STAMP" &&
  echo "$(date '+%F %T') published" || { echo "$(date '+%F %T') not published; tried again next time"; exit 1; }
