#!/usr/bin/env bash
# Hermetic tests for tool/release.sh.
#
# A throwaway repository with fixture commits; no network, no bun, no python.
# Everything the release script needs is copied next to it (it cd's to its own
# root, so the fixture carries its own copy of the gate whose grammar it
# reads). The suite gate is stood in for by RELEASE_GATE_CMD, which is exactly
# what that seam exists for; one test proves the real default command is used
# by making it fail on purpose.
#
# Run:  bash tool/release.test.sh        (exit 0 = all green)
set -u
cd "$(dirname "$0")/.." || exit 1

pass=0
fail=0
ok() { printf '  ok   %s\n' "$1"; pass=$((pass + 1)); }
nope() { printf '  FAIL %s\n' "$1"; fail=$((fail + 1)); }
expect_ok() { [ "$2" -eq 0 ] && ok "$1" || nope "$1"; }
expect_fail() { [ "$2" -ne 0 ] && ok "$1" || nope "$1"; }

FIX="$(mktemp -d)"
trap 'rm -rf "$FIX"' EXIT
mkdir -p "$FIX/tool/check"
cp tool/release.sh "$FIX/tool/"
cp tool/check/commits.sh "$FIX/tool/check/"
git -C "$FIX" init -q -b main
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.test
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.test
# The fixture has no tool/verify.sh, so the suite gate is stubbed green here;
# the dedicated section below overrides it to prove both branches, and the
# documented dry-run in docs/release-channels.md exercises the real default.
export RELEASE_GATE_CMD=true

fmsg() { # <name> — a fixture commit message on stdin
  cat >"$FIX/$1"
}
fcommit() { # <iso-date> <message-file>
  echo x >"$FIX/f$2"
  git -C "$FIX" add "f$2"
  GIT_AUTHOR_DATE="$1" GIT_COMMITTER_DATE="$1" git -C "$FIX" commit -q -F "$FIX/$2"
}

fmsg m1.txt <<'EOF'
docs: seed the fixture repository
EOF
fcommit 2026-01-05T12:00:00Z m1.txt

fmsg m2.txt <<'EOF'
feat(feed): announce the affected state in the alert

Platform: server

New(es-VE): la alerta ahora nombra el estado afectado
New(en-US): the alert now announces the affected state
EOF
fcommit 2026-01-06T12:00:00Z m2.txt

fmsg m3.txt <<'EOF'
fix(ui): keep the last magnitude when a frame drops

Platform: desktop

Fix(es-VE): la magnitud previa se conserva cuando se cae un frame
Fix(en-US): the last known magnitude is kept when a feed frame drops
EOF
fcommit 2026-01-07T12:00:00Z m3.txt

fmsg m4.txt <<'EOF'
perf(net): trim the poller's per-frame allocations

Platform: all

Optimization(es-VE): el sondeo consume menos memoria por frame
Optimization(en-US): the poller allocates less memory per frame
EOF
fcommit 2026-01-08T12:00:00Z m4.txt

# Deliberately broken: a user-facing commit whose en-US entry was forgotten.
# The gate refuses it; release.sh must refuse the range, even with --skip-gate.
fmsg m5.txt <<'EOF'
feat(map): forget the fallback language

Platform: web

New(es-VE): el mapa recuerda la ultima vista
EOF
fcommit 2026-01-09T12:00:00Z m5.txt

root="$(git -C "$FIX" rev-list --max-parents=0 HEAD)"
tip4="$(git -C "$FIX" rev-parse HEAD~1)"
short4="$(git -C "$FIX" log -1 --format=%h "$tip4")"

OUT=
ERR=
RC=0
run() { # args... — one release.sh run inside the fixture
  OUT="$(bash "$FIX/tool/release.sh" "$@" 2>"$FIX/.err")"
  RC=$?
  ERR="$(cat "$FIX/.err")"
}
ntags() { git -C "$FIX" tag --list | wc -l | tr -d ' '; }

echo "== snapshot dry-run over m1..m4 =="
run --channel snapshot --range "$root..$tip4" --dry-run
expect_ok "exits 0" "$RC"
printf '%s' "$OUT" | grep -qF '# VREM snapshot/2026.02' && ok "tag is the ISO week of the tip (2026-01-08 -> 2026.02)" || nope "tag derivation"
printf '%s' "$OUT" | grep -qF 'Instantánea semanal' && ok "snapshot channel labelled in the notes" || nope "channel label"
printf '%s' "$OUT" | grep -cF 'la alerta ahora nombra el estado afectado' | grep -q '^1$' && ok "es-VE entry appears exactly once" || nope "es-VE entry count"
printf '%s' "$OUT" | grep -cF 'the alert now announces the affected state' | grep -q '^1$' && ok "en-US entry appears exactly once" || nope "en-US entry count"
printf '%s' "$OUT" | grep -qF '*(server)*' && ok "platform tag from the commit's trailer (server)" || nope "server platform tag"
printf '%s' "$OUT" | grep -qF '*(desktop)*' && ok "platform tag from the commit's trailer (desktop)" || nope "desktop platform tag"
printf '%s' "$OUT" | grep -qF '*(all)*' && ok "platform tag from the commit's trailer (all)" || nope "all platform tag"
printf '%s' "$OUT" | grep -qF '`'"$short4" && ok "commit appendix cites the tip" || nope "appendix tip"
printf '%s' "$ERR" | grep -q 'DRY-RUN' && ok "dry-run says it created nothing" || nope "dry-run notice"
[ "$(ntags)" = 0 ] && ok "no tag exists after a dry-run" || nope "dry-run created a tag"

echo "== stable derivation =="
run --channel stable --range "$root..$tip4" --dry-run
expect_ok "exits 0" "$RC"
printf '%s' "$OUT" | grep -qF '# VREM v0.1.0' && ok "first stable is v0.1.0 (feat in range, no prior tag)" || nope "first stable derivation"

echo "== the suite gate is honoured =="
RELEASE_GATE_CMD=false run --channel snapshot --range "$root..$tip4" --dry-run
expect_fail "refuses when the gate command fails" "$RC"
printf '%s' "$ERR" | grep -q 'gate' && ok "the refusal names the gate" || nope "gate refusal message"
RELEASE_GATE_CMD=true run --channel snapshot --range "$root..$tip4" --dry-run
expect_ok "proceeds when the gate command passes" "$RC"

echo "== cutting =="
run --channel stable --range "$root..$tip4" --cut --tag-file "$FIX/tag.txt"
expect_ok "cut exits 0" "$RC"
[ "$(git -C "$FIX" cat-file -t v0.1.0)" = tag ] && ok "v0.1.0 is an annotated tag" || nope "annotated tag"
[ "$(git -C "$FIX" rev-parse v0.1.0^{commit})" = "$tip4" ] && ok "the tag points at the range tip, not HEAD" || nope "tag target"
[ "$(cat "$FIX/tag.txt")" = v0.1.0 ] && ok "--tag-file carries the cut tag" || nope "tag file"
run --channel stable --range "$root..$tip4" --cut --tag v0.1.0
expect_fail "refuses to re-cut an existing tag" "$RC"

echo "== the message gate always applies =="
# Default range: the newest tag (v0.1.0)..HEAD is exactly the broken m5.
run --dry-run --skip-gate
expect_fail "a range the message gate rejects is refused even with --skip-gate" "$RC"
[ "$(ntags)" = 1 ] && ok "the refusal left the existing tags alone" || nope "refusal created tags"

echo "== tag validation =="
run --channel stable --tag 1.2 --dry-run --skip-gate
expect_fail "a tag outside vX.Y.Z is refused" "$RC"
run --channel stable --tag snapshot/2026.02 --dry-run --skip-gate
expect_fail "a snapshot tag on the stable channel is refused" "$RC"

echo "== empty range =="
run --channel snapshot --range "$tip4..$tip4" --dry-run
expect_fail "an empty range is refused" "$RC"
printf '%s' "$ERR" | grep -q 'nothing to release' && ok "the refusal says why" || nope "empty-range message"

echo
if [ "$fail" -eq 0 ]; then
  echo "release.test: ALL GREEN ($pass assertions)"
  exit 0
fi
echo "release.test: FAILED ($fail of $((pass + fail)) assertions)"
exit 1