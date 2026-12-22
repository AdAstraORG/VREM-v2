#!/usr/bin/env bash
# Pre-merge verification harness — run before merging any agent/* branch.
#
# The coordinator merges A2 -> A3 -> A1. Every merge point needs the same
# answer: is the whole suite still green? This script is that answer in one
# command. It never fixes anything, never edits files — it only measures and
# reports. Exit 0 = all green; exit 1 = not green (find out why before merging).
#
# Usage:   bash tool/verify.sh            (from anywhere inside VREM/)
#
# Suites (counts are the floor from 2026-10-13, not a ceiling — more tests
# landing is good; a count DROPPING is a finding):
#   net      bun   >= 90   (spine + node ingest + schema derivation)
#   physics  bun   >= 44   (mmi/shaking/countdown vs the corpus + golden)
#   physics  rust  >= 13   (seismology.rs twin, standalone rustc --test)
#   server   rust  >= 15   (vrem-server: EEW nativa, atenuación, feed,
#                           store, HTTP replay — cargo test --locked)
#   node     py    >= 393  (ShakeFilter 33 + on-site EEW 38 + slagg 134
#                          + noise detect 35 + noise calibrate 99 + daemon 54)
#   pc       bun   >= 201  (the PC client fork's own suite: intensity mapping,
#                          NET adapter, stream, nodes, area, bin v2, CJK sweep,
#                          felt adapter)
#   bots     bun   >= 50   (chat bot: format, dedupe, gates, quiet hours,
#                          stream, sender)
#   android  gradle >= 4   (golden-vector parity: Kotlin port vs calibrate.py)
#   schema   py    >= 12   (the records this repo ships + the reference's own
#                          output + every schema's $refs + the NET's registry
#                          contract, vs node-frame.schema)
#   replay   bun   >= 18   (the replay catalog: provenance + the real NET
#                          replayed end to end, goldens byte-compared)
#   release  bash  >= 27   (the release cutter against a fixture repo: tag
#                          derivation, bilingual verbatim notes, refusals)
#
# The android suite is the only one with an EXTERNAL dependency: a JDK, the
# Android SDK and the committed wrapper. When any of those is absent it prints
# SKIPPED and the gate stays green, because a missing toolchain is not a
# regression -- but it never prints OK, because a gate that reports success
# without running anything is worse than one that reports nothing. The same
# reasoning as the node floor's data dependency, stated for the same reason.
#
# The schema suite is the second with an external dependency (`jsonschema`) and
# the only one that validates INSTANCES rather than running code. It exists
# because main @ bdce83d was ALL GREEN while shipping three calibration records
# its own schema rejects -- no suite had ever validated one. It gets the same
# SKIPPED-never-OK treatment, and for the same reason.

set -u
cd "$(dirname "$0")/.." || exit 1

fail=0
summary=""

count_bun_passes() { grep -E '^[[:space:]]*[0-9]+ pass' | grep -oE '[0-9]+' | head -1; }

bun_suite() { # dir label floor
  local out pass
  section "$2 (bun)"
  out=$(cd "$1" && bun test 2>&1)
  status=$?
  echo "$out" | tail -4
  pass=$(echo "$out" | count_bun_passes)
  if [ "$status" -eq 0 ] && [ "${pass:-0}" -ge "$3" ]; then
    summary+="  $2: OK ($pass pass, floor $3)"$'\n'
  else
    summary+="  $2: FAILED ($(( ${pass:-0} )) pass < floor $3, exit $status)"$'\n'
    fail=1
  fi
}

rust_suite() { # dir label floor
  local tmp out pass
  section "$2 (rustc --test)"
  tmp=$(mktemp -d)
  out=$(cd "$1" && rustc --edition 2021 --test seismology.rs -o "$tmp/seismology_test" 2>&1 && "$tmp/seismology_test" 2>&1)
  status=$?
  echo "$out" | tail -2
  pass=$(echo "$out" | grep -oE '[0-9]+ passed' | grep -oE '[0-9]+' | head -1)
  rm -rf "$tmp"
  if [ "$status" -eq 0 ] && [ "${pass:-0}" -ge "$3" ]; then
    summary+="  $2: OK ($pass passed, floor $3)"$'\n'
  else
    summary+="  $2: FAILED ($(( ${pass:-0} )) passed < floor $3, exit $status)"$'\n'
    fail=1
  fi
}

# Rust server crate suite. Unlike physics/seismology.rs (standalone rustc),
# this is a Cargo crate with serde + ureq; --locked refuses silent lockfile
# drift. The floor is the committed test count with the native EEW grid.
server_suite() { # label floor
  local out status pass
  section "$1 (cargo)"
  if ! command -v cargo >/dev/null 2>&1; then
    echo "cargo is not on PATH -- the server suite cannot run"
    summary+="  $1: SKIPPED (no cargo on PATH)"$'\n'
    return
  fi
  out=$(cargo test --manifest-path server/Cargo.toml --locked 2>&1)
  status=$?
  echo "$out" | tail -3
  pass=$(echo "$out" | grep -oE '[0-9]+ passed' | grep -oE '[0-9]+' | awk '{s+=$1} END {print s+0}')
  if [ "$status" -eq 0 ] && [ "${pass:-0}" -ge "$2" ]; then
    summary+="  $1: OK ($pass passed, floor $2)"$'\n'
  else
    summary+="  $1: FAILED (${pass:-0} passed < floor $2, exit $status)"$'\n'
    fail=1
  fi
}

py_suite() { # label floor runner...
  local out pass py
  section "$1 (python)"
  py=""
  for cand in "${VREM_PY:-}" python3 python; do
    [ -n "$cand" ] || continue
    if command -v "$cand" >/dev/null 2>&1; then
      py="$cand"
      break
    fi
  done
  if [ -z "$py" ]; then
    echo "no python interpreter on PATH (tried VREM_PY, python3, python)"
    summary+="  $1: SKIPPED (no python)"$'\n'
    return
  fi
  out=$("$py" "${@:3}" 2>&1)
  status=$?
  echo "$out" | tail -3
  pass=$(echo "$out" | grep -oE '[0-9]+ passed' | grep -oE '[0-9]+' | \
         awk '{s+=$1} END {print s+0}')
  if [ "$status" -eq 0 ] && [ "${pass:-0}" -ge "$2" ]; then
    summary+="  $1: OK ($pass passed, floor $2)"$'\n'
  else
    summary+="  $1: FAILED (${pass:-0} passed < floor $2, exit $status)"$'\n'
    fail=1
  fi
}

section() { printf '\n=== %s ===\n' "$1"; }

# The PC client suite -- the fork's own tests, run in place.
#
# It is deliberately NOT self-contained. `src/vrem/physics.ts` imports this
# repository's reference physics (`physics/mmi`, `physics/shaking`) and
# `src/vrem/types.ts` imports `net/src/types`: both are the house
# drift-protection pattern, importing the reference instead of re-declaring it.
# The consequence is that this suite cannot be run from an isolated copy of
# `apps/pc` -- proved, not assumed: copied to a temp dir without the repo above
# it, it drops from 123 tests to 57 and fails on `physics/mmi`. That is a
# feature for a merge gate. It is the only thing that pins the fork's predicted
# intensity to VREM's physics and its wire types to the NET's, so it is exactly
# the suite that should run before this wave's largest diff lands.
#
# INSTALL REQUIREMENT (corrected 2026-10-16): apps/pc now reaches
# @tauri-apps/api/core -- a DECLARED dependency -- so the pc suite needs
# `bun install --frozen-lockfile` in apps/pc on a fresh checkout. A tree
# without node_modules fails pc at 108/123 with "Cannot find module"; main
# passes only because its checkout already has node_modules. Found
# independently by three lanes during the Phase-3 wave; every worktree gate
# run after this note needs the install first. The skip condition is still
# deliberately narrow -- a missing bun or a missing fork is SKIPPED, but a
# missing `physics/` or `net/` is a FAILED suite, because that is a real
# break.
#
# The floor is 201. A DROPPING count means the fork's own tests stopped running,
# which is a finding to report, never a floor to lower.
pc_suite() { # label floor
  local dir="apps/pc/packages/core" out status pass
  section "$1 (bun test)"
  if ! command -v bun >/dev/null 2>&1; then
    echo "bun is not on PATH -- the PC suite cannot run"
    summary+="  $1: SKIPPED (no bun on PATH)"$'\n'
    return
  fi
  if [ ! -d "$dir/test" ]; then
    echo "no $dir/test -- the PC client is not present in this checkout"
    summary+="  $1: SKIPPED (no apps/pc test directory)"$'\n'
    return
  fi
  out=$(cd "$dir" && bun test 2>&1)
  status=$?
  echo "$out" | tail -4
  pass=$(echo "$out" | count_bun_passes)
  if [ "$status" -eq 0 ] && [ "${pass:-0}" -ge "$2" ]; then
    summary+="  $1: OK ($pass pass, floor $2)"$'\n'
  else
    summary+="  $1: FAILED (${pass:-0} pass < floor $2, exit $status)"$'\n'
    fail=1
  fi
}

# The schema suite -- the arbiter for "accepted by $defs/calibrationRecord".
#
# It validates the calibration records this repository ships, the node daemon's
# committed frame, the reference's own live to_record() output, and every
# $ref in schemas/. It needs `jsonschema`, which the stdlib does not carry, so
# it probes for an interpreter that has it: VREM_PY, then python3, then python.
# Absent everywhere, it prints SKIPPED and stays green -- but never OK.
schema_suite() { # label floor
  local py out status pass
  section "$1 (jsonschema)"
  py=""
  for cand in "${VREM_PY:-}" python3 python; do
    [ -n "$cand" ] || continue
    if command -v "$cand" >/dev/null 2>&1 && \
       "$cand" -c 'import jsonschema' >/dev/null 2>&1; then
      py="$cand"; break
    fi
  done
  if [ -z "$py" ]; then
    echo "no interpreter carrying jsonschema (tried VREM_PY, python3, python)"
    echo "fix: python -m pip install jsonschema   -- or set VREM_PY to one that has it"
    summary+="  $1: SKIPPED (no jsonschema)"$'\n'
    return
  fi
  echo "interpreter: $py"
  out=$(PYTHONDONTWRITEBYTECODE=1 "$py" tool/check/schema_records.py 2>&1)
  status=$?
  echo "$out" | tail -14
  pass=$(echo "$out" | grep -oE '[0-9]+ passed' | grep -oE '[0-9]+' | head -1)
  if [ "$status" -eq 0 ] && [ "${pass:-0}" -ge "$2" ]; then
    summary+="  $1: OK ($pass passed, floor $2)"$'\n'
  else
    summary+="  $1: FAILED (${pass:-0} passed < floor $2, exit $status)"$'\n'
    fail=1
  fi
}

# The Android parity suite. Unlike every other suite here it can be UNRUNNABLE
# rather than failing, so it gets a third outcome: SKIPPED, stated out loud.
#
# `sh ./gradlew` rather than `./gradlew`: on Windows git records mode 100644 and
# the exec bit is lost, so a direct invocation fails with "Permission denied" on
# a checkout that is perfectly fine. The shell script is POSIX sh either way.
android_suite() { # label min_tests
  local dir="apps/android" out status xml tests fails errs
  section "$1 (gradle)"
  if [ ! -f "$dir/gradlew" ]; then
    echo "no $dir/gradlew -- the wrapper is not committed"
    summary+="  $1: SKIPPED (no gradle wrapper)"$'\n'
    return
  fi
  if [ ! -f "$dir/local.properties" ] && [ -z "${ANDROID_HOME:-}" ] && [ -z "${ANDROID_SDK_ROOT:-}" ]; then
    echo "no $dir/local.properties and no ANDROID_HOME / ANDROID_SDK_ROOT"
    summary+="  $1: SKIPPED (no Android SDK)"$'\n'
    return
  fi
  if [ -z "${JAVA_HOME:-}" ] && ! command -v java >/dev/null 2>&1; then
    echo "no java on PATH and no JAVA_HOME"
    summary+="  $1: SKIPPED (no JDK)"$'\n'
    return
  fi
  xml="$dir/app/build/test-results/testDebugUnitTest"
  rm -rf "$xml"   # so a stale report cannot be read as this run's
  out=$(cd "$dir" && sh ./gradlew :app:testDebugUnitTest --console=plain 2>&1)
  status=$?
  echo "$out" | tail -5
  # Counted from the JUnit XML, not from the exit code: a build that reports
  # zero tests and exits 0 is precisely the silent pass this guard exists for,
  # and it is what a mis-scoped task filter produces.
  tests=$(grep -h -o 'tests="[0-9]*"'    "$xml"/*.xml 2>/dev/null | grep -oE '[0-9]+' | awk '{s+=$1} END {print s+0}')
  fails=$(grep -h -o 'failures="[0-9]*"' "$xml"/*.xml 2>/dev/null | grep -oE '[0-9]+' | awk '{s+=$1} END {print s+0}')
  errs=$(grep -h -o 'errors="[0-9]*"'    "$xml"/*.xml 2>/dev/null | grep -oE '[0-9]+' | awk '{s+=$1} END {print s+0}')
  if [ "$status" -eq 0 ] && [ "${tests:-0}" -ge "$2" ] && [ "${fails:-0}" -eq 0 ] && [ "${errs:-0}" -eq 0 ]; then
    summary+="  $1: OK ($tests tests, floor $2)"$'\n'
  else
    summary+="  $1: FAILED ($tests tests, $fails failures, $errs errors, exit $status)"$'\n'
    fail=1
  fi
}

# The release cutter's own suite. Hermetic: a throwaway fixture repo, no bun,
# no python, no network -- it exercises tool/release.sh end to end (tag
# derivation, bilingual verbatim notes, and the refusals: a red gate, a range
# the message gate rejects, an existing tag, a malformed tag, an empty range
# never leave a tag behind). The notes grammar is read out of
# tool/check/commits.sh at run time, so this suite also pins the cutter and
# the gate to one grammar. The floor is the assertion count today; a DROPPING
# count means the cutter lost coverage -- a finding, not a floor to lower.
release_suite() { # label floor
  local out status pass
  section "$1 (fixture repo)"
  out=$(bash tool/release.test.sh 2>&1)
  status=$?
  echo "$out" | tail -2
  pass=$(echo "$out" | grep -oE '[0-9]+ assertions' | grep -oE '[0-9]+' | tail -1)
  if [ "$status" -eq 0 ] && [ "${pass:-0}" -ge "$2" ]; then
    summary+="  $1: OK ($pass assertions, floor $2)"$'\n'
  else
    summary+="  $1: FAILED (${pass:-0} assertions < floor $2, exit $status)"$'\n'
    fail=1
  fi
}
bun_suite  "net"     "net suite"         90
bun_suite  "physics" "physics suite"     44
rust_suite "physics" "physics rust twin" 13
server_suite "server" 15
# 393 = the three legacy suites (205) + noise detect (35) + noise calibrate
# (99) + the node daemon (54). The two noise suites gain 2 assertions each once
# node/noise/data/ is present, because their real-data sections stop skipping --
# so this floor assumes A1's committed sample is checked out. If the floor fails
# by exactly 4, that is what happened, and the fix is to check out the data, not
# to lower the floor.
py_suite   "node suite" 393 node/run_all.py
# 123 = the PC client fork's own suite (8 files): the intensity mapping and its
# scale lockstep, the NET record adapter, the SSE stream, the node/station
# layer, the predicted-intensity area, bin v2's negative coordinates, and the
# source sweep that keeps CWA sub-grade glyphs out of live code. Those tests
# read VREM's physics/ and net/ on purpose, so this floor is only honest from
# inside the repository -- see pc_suite's comment for the probe that proved it.
pc_suite   "pc suite" 201
# The bots suite is zero npm-dependency, but it imports physics/ and
# net/src/types on purpose (the house drift-protection pattern), so like the
# PC suite it is only honest from inside the repository. A checkout without
# bots/ skips cleanly -- the suite is additive by construction.
if [ -d "bots/test" ]; then
  bun_suite  "bots"    "bots suite"        50
else
  section "bots suite (bun)"
  echo "no bots/test -- the bots lane is not present in this checkout"
  summary+="  bots suite: SKIPPED (no bots test directory)"$'\n'
fi
# 4 = the golden-vector scenarios in the suite today. This is the pin between
# the Kotlin port and the Python reference, so a DROPPING count means the pin
# got looser -- a finding, not a floor to lower. Regenerating the vectors to
# make a red test green unpins every published threshold (see
# apps/android/README.md); the port moves, never the reference.
android_suite "android parity" 4
# 16 = 1 $ref-resolution check across schemas/ + 4 shipped calibration records +
# the daemon fixture + the reference's live to_record() + the diagnostic dump's
# survival + 3 caveats-contract checks + 2 N21 registry-contract checks (a
# caveated calibrated descriptor validates; the D6 contradiction is refused)
# + 3 N22 checks (an unobserved calibrator emits no record; that empty record is
# refused by the schema; one observation at t=0 is a measurement, not absence).
# The records and the contracts are the ones that must never drop: they are
# what "a record its own schema rejects turns the gate red" is made of.
schema_suite "schema records" 16
# The replay/verification catalog (Phase 4). bun tool/replay/verify.ts boots
# the REAL NET in-process with --replay and a loopback-only harness: boot-time
# pollers cannot interleave, the push publisher cannot publish, and the store
# holds exactly what the replay put there. Per entry it checks the provenance
# (sha256, fields, validators-or-honest-note) and compares what the NET said
# to the entry's golden after run-stamps are normalised. The floor is the
# assertion count with the entries committed today; a DROPPING count means the
# catalog lost checks -- a finding, not a floor to lower.
replay_suite() { # label floor
  local out status pass
  section "$1 (catalog)"
  out=$(bun tool/replay/verify.ts 2>&1)
  status=$?
  echo "$out" | tail -2
  pass=$(echo "$out" | grep -oE 'replay-verify: ALL GREEN \([0-9]+ assertions' | grep -oE '[0-9]+' | head -1)
  if [ "$status" -eq 0 ] && [ "${pass:-0}" -ge "$2" ]; then
    summary+="  $1: OK ($pass assertions, floor $2)"$'\n'
  else
    summary+="  $1: FAILED (${pass:-0} assertions < floor $2, exit $status)"$'\n'
    fail=1
  fi
}
release_suite "release cutter" 27
replay_suite "replay catalog" 18

section "verdict"
printf '%s' "$summary"
if [ "$fail" -eq 0 ]; then
  echo "ALL GREEN — safe to merge."
else
  echo "NOT GREEN — find out why before merging. Do not merge red."
fi
exit "$fail"
