#!/bin/bash
# Run on the server just before each nightly (systemd ExecStartPre, 25 October
# 2026, the owner's request): bring the code up to date with GitHub, safely.
#
#   - only a fast-forward to what GitHub holds; nothing local is merged
#   - if the update changes the database's structure (a new migration), it is
#     NOT applied unattended: the old code stays and the log says a person is
#     needed
#   - if the packages changed, they are installed; if the new code does not
#     type-check, or fails the automatic checks, the old code is put back
#   - a product whose verified kind of food is already wrong tonight, because a
#     store moved it, does not stop an update; one the NEW code gets wrong does
#
# Whatever happens, the night then runs - on the new code or on the old - and
# the log says which. It never stops the nightly.

# This file can be replaced by the very update it performs, and bash reads a
# script as it runs: so it runs from a fixed copy.
if [ -z "$UPDATE_COPY" ]; then
  COPY=$(mktemp /tmp/update-before-nightly.XXXXXX)
  cp "$0" "$COPY"
  UPDATE_COPY=1 PROJECT="$(cd "$(dirname "$0")/.." && pwd)" exec bash "$COPY"
fi
cd "$PROJECT" || exit 0
mkdir -p logs
LOG="logs/update-before-nightly-$(date +%F).log"
exec >>"$LOG" 2>&1
echo "=== $(date '+%F %T')"

PREV=$(git rev-parse HEAD)
if ! timeout 1m git fetch -q origin; then echo "could not reach GitHub: running on $(git rev-parse --short HEAD)"; exit 0; fi
NEXT=$(git rev-parse origin/main)
if [ "$PREV" = "$NEXT" ]; then echo "already up to date: $(git rev-parse --short HEAD)"; exit 0; fi

if git diff --name-only "$PREV" "$NEXT" | grep -q '^prisma/migrations/'; then
  echo "the update changes the database structure (a migration): NOT applied unattended; running on $(git rev-parse --short HEAD)"
  exit 0
fi

# The verified products (data/kind-gold*.json) whose kind is not the verified one,
# as "STORE number", one a line. Fails when the list could not be made.
wrong_kinds() {
  local out
  out=$(npm run -s kinds:gold 2>&1)
  echo "$out" | grep -q 'verified products checked' || return 1
  echo "$out" | grep -oE '^  (CONTINENTE|PINGO_DOCE|AUCHAN) [0-9]+' | sed 's/^  //' | sort -u
}
# Before the update, with the code in use.
WRONG_BEFORE=$(wrong_kinds) && KNOWN_BEFORE=yes || KNOWN_BEFORE=no

if ! git merge -q --ff-only "$NEXT"; then
  echo "could not fast-forward (local changes on the server?): running on $(git rev-parse --short HEAD)"
  exit 0
fi

rollback() {
  trap - TERM INT
  echo "$1 - putting back $(git rev-parse --short "$PREV")"
  git reset -q --hard "$PREV"
  # The packages the old code was running on, set aside below: put back as they
  # were, without the network.
  if [ -d .node_modules.before ]; then rm -rf node_modules; mv .node_modules.before node_modules; fi
  npx prisma generate >/dev/null 2>&1
  exit 0
}
# Stopped half-way (the system allows 15 minutes): never leave new, untested code.
trap 'rollback "the update was stopped before it finished"' TERM INT

# `npm ci` empties node_modules before it downloads: a network failure there used
# to leave nothing to run the night with (found 22 December 2026). The name starts
# with a dot so the type-check does not read them: as "node_modules.before" it took
# them for our own code, ran out of memory and refused a good update (23 December).
if git diff --name-only "$PREV" "$NEXT" | grep -q '^package-lock.json$'; then
  rm -rf .node_modules.before
  mv node_modules .node_modules.before || rollback "the packages in use could not be set aside"
  INSTALL="logs/update-before-nightly-packages-$(date +%F).log"
  timeout 4m npm ci --no-audit --no-fund >"$INSTALL" 2>&1 || rollback "installing the packages failed (see $INSTALL)"
fi
# The database client is written by the prisma package: again when either changes.
if git diff --name-only "$PREV" "$NEXT" | grep -qE '^(prisma/schema.prisma|package-lock.json)$'; then
  npx prisma generate >/dev/null 2>&1 || rollback "generating the database client failed"
fi
TYPES="logs/update-before-nightly-types-$(date +%F).log"
npx tsc --noEmit >"$TYPES" 2>&1 || rollback "the new code does not type-check (see $TYPES)"
# The verified kinds, apart: the same products may be wrong as before the update,
# not one more. If either list could not be made, the update is not trusted.
[ "$KNOWN_BEFORE" = yes ] || rollback "the verified kinds could not be read before the update"
WRONG_AFTER=$(wrong_kinds) || rollback "the verified kinds could not be read with the new code"
NEWLY_WRONG=$(comm -13 <(echo "$WRONG_BEFORE") <(echo "$WRONG_AFTER") | grep .)
[ -z "$NEWLY_WRONG" ] || rollback "the new code changes the verified kind of: $(echo "$NEWLY_WRONG" | paste -sd, -)"
[ -z "$WRONG_AFTER" ] || echo "verified kinds already wrong before the update, not a reason to refuse it: $(echo "$WRONG_AFTER" | paste -sd, -)"

# The full automatic checks (about 1,000, on a copy of the database, no store
# requests; about 2 minutes) - the owner's choice, 25 October 2026.
timeout 6m npm run -s verify:nightly -- --code-only >"logs/update-before-nightly-checks-$(date +%F).log" 2>&1 || rollback "the new code fails the automatic checks (see logs/update-before-nightly-checks-$(date +%F).log)"

trap - TERM INT
rm -rf .node_modules.before
echo "updated $(git rev-parse --short "$PREV") -> $(git rev-parse --short HEAD): $(git log -1 --format=%s)"
exit 0
