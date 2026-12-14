#!/usr/bin/env bash
# Fail if a shipped phone-core file carries the test-only `testkit` code (the
# software passkey, the loopback tunnel host, the boundary corpus, the
# injected-ephemeral handshake).
#
#   crates/ligus-mobile/scripts/check-no-testkit.sh FILE...
#
# FILE is an archive (.aar, .zip, .jar: every entry is searched) or a
# library or source file. Names are matched without case, since UniFFI
# lowercases them in its symbol names. Exits 1 and names the file and the
# marker on a match, 2 on a usage error.
set -euo pipefail

[ $# -gt 0 ] || { echo "check-no-testkit.sh: need at least one FILE" >&2; exit 2; }
markers='ligus_mobile_testkit|softpasskey|loopbackhost|boundary_cases|with_ephemeral_for_tests'

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
status=0
n=0
for f in "$@"; do
  [ -f "$f" ] || { echo "check-no-testkit.sh: no such file: $f" >&2; exit 2; }
  case "$f" in
    *.aar|*.zip|*.jar)
      n=$((n + 1)); d="$scratch/$n"; mkdir -p "$d"
      python3 -I -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$f" "$d"
      where="$d" ;;
    *) d=""; where="$f" ;;
  esac
  if hits="$(grep -rlaiE "$markers" "$where" 2>/dev/null)"; then
    while read -r h; do
      m="$(grep -aoiE "$markers" "$h" | head -1)"
      echo "check-no-testkit.sh: $f: ${d:+${h#"$d"/} }carries testkit code ($m)" >&2
    done <<< "$hits"
    status=1
  fi
done
[ "$status" = 0 ] && echo "check-no-testkit.sh: no testkit code in $# file(s)" >&2
exit "$status"
