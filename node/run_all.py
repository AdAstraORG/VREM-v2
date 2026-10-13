#!/usr/bin/env python3
"""Run every node test. Stdlib only, no pytest, no discovery magic.

    python node/run_all.py

Each suite is a standalone script with its own `check()` counter and its own
exit code — the legacy estate's convention, and a good one: a test file you can
run on a volunteer's laptop with nothing installed is a test file that gets run.
This just runs them in order and totals the assertions.

Exit code is non-zero if any suite fails.
"""

import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

SUITES = [
    ("ShakeFilter  (phone DC-offset correction)", "test_shake_filter.py"),
    ("on-site EEW  (Wu & Kanamori single-station picker)", "test_onsite_eew.py"),
    ("slagg        (SeedLink v3+v4 aggregator, offline)", "test_slagg.py"),
]


def main() -> int:
    print("=" * 74)
    print("VREM node — test suites")
    print("=" * 74)

    failures = []
    for label, script in SUITES:
        print(f"\n>>> {label}  ({script})\n")
        proc = subprocess.run([sys.executable, str(HERE / script)],
                              cwd=str(HERE))
        if proc.returncode != 0:
            failures.append(script)

    print()
    print("=" * 74)
    if failures:
        print(f"FAILED: {len(failures)} of {len(SUITES)} suites — "
              + ", ".join(failures))
        return 1
    print(f"OK: all {len(SUITES)} suites passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
