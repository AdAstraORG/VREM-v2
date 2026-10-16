# Release channels

Phase 4. The promise of this layer: **an outsider can audit what the system
would have said, and when.** A release is not a zip somebody remembered to
build — it is a tag on a history whose commit messages *are* the release note
(`commit.md`), cut only when the whole gate is green, published as a draft
until a human has read it.

Two channels, one cutter: `tool/release.sh`. Everything below is that script
plus `.github/workflows/release.yml`.

## The channels

| channel | tag | meaning |
|---|---|---|
| stable | `vX.Y.Z` | cut **by hand** when the lead says go. First stable is `v0.1.0`; any `feat` in the range bumps the minor, otherwise the patch. A major bump is an explicit `--tag vX.Y.0` decision. |
| weekly snapshot | `snapshot/YYYY.WW` | the ISO year.week of the **range tip's commit date (UTC)** — derived from history, never from the wall clock, so the same range always derives the same tag. One per ISO week; the cron cuts it, a human publishes it. |

Both are annotated tags on the **tip of the release range**, and both are
immutable: cutting an existing tag is refused, and so is a tag that does not
match its channel's shape — a typo'd tag is forever.

## What a cut requires

1. **The commit-message gate passes on the range.** Notes are read out of the
   messages; a range the gate rejects has no notes to publish. This gate is
   never skippable.
2. **`tool/verify.sh` is ALL GREEN.** Refused otherwise — a release nobody
   should trust does not get tagged. (`--skip-gate` exists only to re-print a
   plan when the gate ran green on this exact tree moments ago; `--cut`
   without a green gate is refused regardless.)
3. Then, and only then, the tag is created. Publishing is a separate, human
   step (below).

## How a release is cut

Locally (what the lead does to press go):

```sh
bash tool/release.sh                                    # plan: next weekly snapshot
bash tool/release.sh --channel snapshot --cut           # cut it (gate runs first)
bash tool/release.sh --channel stable --cut             # plan/ cut stable (v0.1.0 first time)
bash tool/release.sh --channel stable --tag v1.0.0 --cut  # an explicit major
```

In CI (`.github/workflows/release.yml`):

- **Weekly cron**, Mondays 09:00 UTC = 05:00 in Venezuela: cut the snapshot,
  open the **draft** release. Unattended, but a draft ships nothing — the
  morning brings a finished draft, not a published release.
- **Manual dispatch**, two inputs: `channel` and `cut`. Unchecked `cut` is a
  plan-only run; the notes land in the job summary for review.
- The draft is created with `gh release create --draft --target $GITHUB_SHA`
  — the exact commit the gate validated. `GITHUB_TOKEN` only; no secrets in
  this repo. A human reads the draft and presses publish.

## How the notes derive

No human writes release notes. `tool/release.sh` walks the range and:

- reads the entry grammar, the user-facing types and the required locales
  **out of `tool/check/commits.sh` at run time** — one grammar, two consumers;
  if the gate's grammar moves, the cutter follows, and if the file goes
  missing the cutter refuses rather than guess;
- publishes every `New|Optimization|Fix(es-VE|en-US): ...` line **verbatim**,
  as parallel `es-VE` and `en-US` lists, each entry tagged with its own
  commit's `Platform:` trailer and its short SHA;
- appends every non-merge commit (`sha subject`) so "what shipped" is
  answerable without leaving the note.

Wrinkle, stated because it is visible in old notes: a commit may wrap one
entry across several body lines. The grammar counts the first line (that is
what the gate counts too); the continuation lines live in the linked commit,
where the note's SHA points.

## Proven, not promised

The full pipeline, run for real on this tree (`agent/trust`, gate wired into
`tool/verify.sh`), against the PC-client wave:

```text
$ bash tool/release.sh --channel snapshot --range a5cb33e..81ea747 \
      --notes-file /tmp/vrem-notes-snapshot.md
commit gate: 18 commit(s) OK
release: gate: bash tool/verify.sh
release: tag       snapshot/2026.42
release: range     a5cb33e..81ea747 (18 commits, 7 user-facing, 14 entries)
release: DRY-RUN   nothing was created (pass --cut to tag)

=== verdict ===                                  # the gate, inside the run
  net suite: OK (97 pass, floor 90)
  physics suite: OK (44 pass, floor 44)
  physics rust twin: OK (13 passed, floor 13)
  node suite: OK (436 passed, floor 393)
  web suite: OK (113 pass, floor 97)
  pc suite: OK (123 pass, floor 123)
  android parity: SKIPPED (no Android SDK)
  schema records: OK (16 passed, floor 16)
  release cutter: OK (27 assertions, floor 27)
ALL GREEN — safe to merge.
```

and the note it assembled (excerpt):

```markdown
# VREM snapshot/2026.42

Instantánea semanal (weekly snapshot) · corte/cut 2026-10-16 19:21Z · rango/range `a5cb33e..81ea747` (18 commits, +1 merges)

## Novedades (es-VE)

- *(desktop)* el cliente toma los datos en vivo de VREM-NET en vez de ExpTech — `396d6a0`
- *(web)* el mapa abre en Venezuela, no en Taiwán — `b6332f4`
...

## What's new (en-US)

- *(desktop)* the client takes its live data from VREM-NET instead of ExpTech — `396d6a0`
- *(web)* the map opens on Venezuela, not Taiwan — `b6332f4`
...

## Commits (18)
- `34ef14a` docs(pc): wave 1b visual baseline - the Taiwan UI as imported
...
```

The stable channel over the whole history derives `v0.1.0` the same way
(123 non-merge commits, 58 user-facing, 134 entries; run with `--skip-gate`
seconds after the gate above had gone green on the same tree).

`tool/release.test.sh` pins all of this hermetically — a throwaway fixture
repo, no network: tag derivation (ISO week and semver), verbatim bilingual
notes with platform tags, tag-point-at-range-tip, and every refusal (red gate,
rejected range, existing tag, malformed tag, empty range) leaving no tag
behind. It runs in the gate as the `release cutter` suite (floor 27).

## Honest limits

- On a CI image the android parity and schema suites report **SKIPPED** (no
  Android SDK / no `jsonschema`) — green-with-skips is the gate's own honest
  third state, never a faked OK. The human who publishes re-runs the full
  gate locally first; the lead's merge procedure does anyway.
- The net suite boots the NET on fixed port 8787; two gates running at once
  on one machine collide and the suite drops assertions (documented in
  `net/test/node.test.ts`). Until that is fixed, do not run two gates
  concurrently on one worktree machine — seen for real during this wave.
- `--dry-run` is the default and creates nothing in git; it writes its two
  `--*-file` outputs only where asked, so a plan can be read before anyone
  cuts.