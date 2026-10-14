# Commit format

**One commit handles one thing that can be independently described, verified,
and reverted.**

The message format is enforced mechanically by `tool/check/commits.sh` — that
script is the specification, and this document is its explanation.
`.githooks/commit-msg` blocks a bad message while you write it,
`.githooks/pre-push` walks the whole range before it leaves your machine, and
the CI `commits` job is the last gate. Enable the hooks:

```sh
git config core.hooksPath .githooks
```

> The gate can only judge format. Commit boundaries, the verification matrix,
> and whether a description is *honest* are still the author's and the
> reviewer's job.

---

## Before you commit

```sh
git branch --show-current
git status --short
git diff --stat
git diff --cached --stat
```

Know which files are staged, unstaged, and untracked. `git diff` alone misses
untracked files. Never drop work that is not yours just to tidy a commit.

---

## Message format

```text
<type>(<scope>): <English summary>

Platform: <all|web|desktop|android|ios|server|relay|bot>

<Category>(es-VE): <entrada en español>
<Category>(en-US): <English entry>
```

A changelog entry requires a `Platform:` trailer (see below).

Example:

```text
feat(notify): announce the affected state in the alert

Platform: android

New(es-VE): la alerta ahora nombra el estado afectado
New(en-US): the alert now announces the affected state
```

The first line is for `git log` and for developers. The categorised entries
describe what the **user actually experiences**; they are assembled verbatim
into the GitHub release notes.

Purely internal changes do not need a changelog entry:

```text
test(replay): cover intensity overlay restoration
docs: define the commit format
ci: gate every pull request on the commit format
```

---

## Summary line

```text
fix(feed): keep the last known magnitude when a feed frame drops
└┬┘ └─┬──┘  └────────────────────┬───────────────────────┘
 type  scope                   summary
```

- Must be **plain-ASCII English**. Spanish belongs in the entry lines, never
  in the summary.
- At most **72 characters**.
- Must not end with a period.

### type

| type | use for | needs an entry |
|---|---|---|
| `feat` | new user-visible capability | yes, `New` |
| `fix` | a bug a user can hit | yes, `Fix` |
| `perf` | same behaviour, faster or lighter | yes, `Optimization` |
| `refactor` | structural change, no visible effect | no |
| `docs` | documentation only | no |
| `test` | tests or test tooling only | no |
| `build` | build, dependencies, packaging, version | no, unless user-visible |
| `ci` | GitHub Actions or the check pipeline | no |
| `style` | formatting only, no semantic change | no |
| `chore` | other maintenance | no |
| `revert` | revert an existing commit | depends on what was reverted |

The type follows **whether a user feels the behaviour**, not which file
changed.

### scope

Optional, lowercase. Common scopes:

- Earthquake data: `feed`, `eew`, `detect`, `intensity`, `report`, `replay`.
- Interface and map: `map`, `ui`, `settings`, `window`.
- Output: `audio`, `speech`, `notify`.
- Delivery: `p2p`, `bot`, `push`.
- Platform and infrastructure: `core`, `web`, `desktop`, `android`, `ios`,
  `server`, `release`, `deps`.

Omit the scope when a change legitimately spans several modules; do not force
it into the wrong one.

### changelog entries

Format, one expression: `Category(locale): text`

- **Category** is one of `New`, `Optimization`, `Fix`.
- **locale** is one of `es-VE`, `es-419`, `en-US`, `pt-BR`.

Every published entry must exist in **both** `es-VE` and `en-US`. The languages
are published as parallel lists, so an entry written in one language and
forgotten in the other silently ships a shorter list. The gate counts them and
fails if they do not pair up.

`es-VE` (Spanish, Venezuela) is the app's own language and the base the others
are counted against. `en-US` is the fallback everyone else reads.

### Platform trailer

```text
Platform: <all|web|desktop|android|ios|server|relay|bot>
```

Required whenever there are changelog entries. The release note marks every
entry with its platforms, and a missing trailer used to mean "all of them" in
silence — which is how a desktop-only fix shipped marked for the web as well.
`all` is a decision; leaving the trailer out is not one.

---

## Merges

A `--no-ff` merge **writes a fresh message**, so it is judged like any other
commit — the same type set, the same 72-character ASCII summary, the same
trailers when it carries entries.

`merge` is not a type, and `Merge branch 'agent/x'` carries no information a
reader does not already have from the parents. The message *is* the release
note, so a wave merge says what the wave was:

```text
chore(app): merge the phase-1 guided calibration flow into main

Brings agent/app onto main. VREM-S becomes apps/android/ as a fresh import
from the estate -- the source repo is an unrelated project, so its history is
deliberately not merged. Phase 1 only: Phase 2 stays blocked on the contract.
```

`chore(<scope>):` is the usual choice, because a merge that only brings
already-described commits together is maintenance, not a new user-visible
behaviour — the entries belong to the commits being merged, not to the merge.

`git merge -F <file>` is the moment to get it right: the hook judges the
message before the merge commit exists, so a rejected message costs an edit
rather than a history rewrite.

> `MERGE_HEAD` was exempt from the hook until 2026-10-14, which is why
> `merge(<scope>):` commits exist in the history. They are left as they are —
> the gate judges messages, not the past. See `.githooks/commit-msg`.

---

## Fixing a rejected message

A commit message cannot be edited after it is pushed, so the repair is a
rebase and a force-push:

```sh
git rebase -i <base>          # mark the offenders as `reword`
git push --force-with-lease
```

`--force-with-lease` rather than `--force`: it refuses if someone else pushed
in the meantime, which is the case where a plain force-push silently destroys
their work.
