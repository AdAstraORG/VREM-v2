# The gate — `tool/verify.sh`, and the suites that can be UNRUNNABLE

`bash tool/verify.sh` from anywhere inside `VREM/`. It never fixes anything and
never edits a file: it measures and reports. Exit 0 = all green; exit 1 = not
green, and a red gate means **find out why before merging**. Do not merge red.

## Every suite reports EXECUTED or SKIPPED

A gate report enumerates each suite with a count and a floor, or with the reason
it did not run:

```
net suite: OK (95 pass, floor 90)
android parity: SKIPPED (no Android SDK)
schema records: OK (12 passed, floor 12)
```

**An android-SKIPPED gate is not an all-green gate and must not be reported as
one.** SKIPPED is a third outcome, distinct from OK: it says the suite did not
run, not that it passed. A gate that reports success without running anything is
worse than one that reports nothing.

## `schema records` needs `jsonschema`

The schema suite is the only one that validates **instances** rather than
running code: the calibration records this repository ships, the reference's own
live `to_record()` output, every `$ref` in `schemas/`, and the NET's registry
contract. It uses `jsonschema`, which the standard library does not carry.

It probes for an interpreter that has it — `$VREM_PY`, then `python3`, then
`python`:

```sh
python -m pip install jsonschema          # or
VREM_PY=/path/to/python-with-jsonschema bash tool/verify.sh
```

If no interpreter carries it, the suite prints **SKIPPED (no jsonschema)** and
the gate stays green — a missing library is an environment fact, not a
regression. **SKIPPED means "install it", not "pass".** Read the verdict line,
not just the exit code.

## Why the schema suite exists at all

`main @ bdce83d` was reported ALL GREEN while shipping three calibration
records its own schema rejects. No suite had ever validated an instance:
`net/test/node.test.ts` asserts the schema's *structure*, and the reference's
schema-gap test asserted that the string `"schemas/"` appears in a file.

There was a structural reason too. Every schema in `schemas/` carries a URN
`$id` and `$ref`s its neighbours by that URN, so a validator without a registry
tries to fetch `urn:vrem:schema:provenance:2` over the network and throws. The
suite builds that registry from `schemas/` and validates entirely offline.

## The floors are floors, not targets

Counts below are the floor from the date noted, not a ceiling: more landing is
good, a count **dropping** is a finding. If a floor fails because a toolchain is
absent, the fix is to install the toolchain — not to lower the floor.

## Related

- `check/commits.sh` — the commit-message gate: the message *is* the changelog,
  so a `feat|fix|perf` commit needs bilingual entries and a `Platform:` trailer.
  Format in `commit.md`.
- `check/schema_records.py` — the schema suite, with its reasoning in its
  docstring.
