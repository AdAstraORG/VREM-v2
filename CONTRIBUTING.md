# Contributing to VREM

Thanks for building this. A few rules keep the project honest and auditable.

## Enable the commit gate

```sh
git config core.hooksPath .githooks
```

This is required. Without it your commits are not checked locally, and CI will
reject them anyway.

## The commit message *is* the release note

Every user-facing change (`feat`, `fix`, `perf`) must carry a bilingual
changelog entry — **`es-VE`** and **`en-US`**. The release notes are assembled
from these lines verbatim and published, so a missing entry is a hole in
something users read.

The full format is in [`commit.md`](./commit.md). Short version:

```text
fix(feed): keep the last known magnitude when a feed frame drops

Platform: server

Fix(es-VE): la magnitud se mantiene cuando se pierde un cuadro del feed
Fix(en-US): the last known magnitude is kept when a feed frame drops
```

## One commit, one thing

A commit should do one thing that can be independently described, verified, and
reverted. Do not mix a refactor with a behaviour change.

## Branch and rebase

Work on a branch. Rebase onto `main` rather than merging into it — a merge
commit is invisible to the commit gate, and a branch that is behind was tested
against a `main` that no longer exists.

```sh
git rebase main
git push --force-with-lease
```

`--force-with-lease` rather than `--force`: it refuses if someone else pushed
in the meantime, which is exactly the case where a plain force-push destroys
their work.

## Working in `../repos/` — the forks

Default: **read-only reference.** A stray edit there is easy to miss, so it is
the wrong place to be casually productive.

There is one exception: **a deliberate upstream contribution.** The forks are
forked to `xdfkenny` precisely so we can push work and open pull requests
(`../CONTEXT.md`). When you make one:

- work on a **branch**, never on `main`;
- follow **that repository's** conventions, not ours — `TREM-Lite`'s gate wants
  `zh-Hant` + `en-US` entries, not our `es-VE`;
- enable its gate locally (`git config core.hooksPath .githooks`) so the commit
  is judged by the repo's own rules;
- do not push without the human's say-so.

**Not yet decided:** whether VREM's *own* app code lives in the fork
(`xdfkenny/VREM` is a fork of `TREM-Lite`, and `CONTEXT.md` calls it "the app we
rebuild on") or in `VREM/` beside the forks. Until that is settled, prefer
`VREM/` for anything that is not clearly an upstream contribution — and ask
rather than guess.

## Honesty over polish

If the system has a blind zone, we say so. If a number is an estimate, we label
it. Trust is the asset the whole project runs on.
