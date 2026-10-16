# apps/pc — the VREM PC client, forked from TREM-Lite

This directory is the **desktop/PC client** of VREM: an unmodified import of
[TREM-Lite](https://github.com/ExpTechTW/TREM-Lite) — *Taiwan Real-time
Earthquake Monitoring*, by **ExpTech Studio (ExpTechTW)** — serving as the base
for the Venezuelan build.

Upstream's own `README.md` is preserved **verbatim** at
[`README.md`](./README.md). It describes the Taiwanese product this code
currently is, and it is not ours to rewrite. This file is the provenance record
for the import.

---

## Provenance — an honest import, not a silent copy

| | |
|---|---|
| **Upstream repository** | https://github.com/ExpTechTW/TREM-Lite |
| **Imported from commit** | `e5c02b58129ea041c8801f82a85cfe1db8957512` (`e5c02b5`) |
| **That commit is** | `refactor(ui): render only when what is shown changes` — YuYu1015, 2026-10-12 +0800 |
| **Upstream version** | `26.1.0-26w39a` (`package.json`) |
| **License** | **AGPL-3.0** — see [`LICENSE`](./LICENSE) |
| **Files imported** | **297**, byte-for-byte identical to `e5c02b5` |
| **Import date** | 2026-10-15 |
| **Reference fork** | `repos/TREM-Lite` (read-only, never committed inside) |

**Upstream history is deliberately NOT merged.** TREM-Lite is an unrelated
project with its own long history; merging it would drag that history into
VREM's and make our changes impossible to read. This is a **fresh import** with
the source commit cited instead — the same pattern as the VREM-S import
(`c907df3`, `apps/android/`).

### How "unmodified" is verified

Every imported blob's hash was compared against `git ls-tree -r e5c02b5`:

```
297 upstream entries : 297 imported entries
CONTENT: IDENTICAL — all 297 blobs match upstream e5c02b5
```

Re-run after building; the result must still hold, with build artifacts as
additions only and never a modification.

**One file needed forcing.** `git archive` exports only tracked files, so the
tree arrived complete — but a plain `git add apps/pc` then silently dropped
`.vscode/settings.json`, because upstream's own `.gitignore` (line 24) carries
`.vscode/*` with only `!.vscode/extensions.json` negated, and upstream tracks
that file anyway. The import is therefore staged with
`git add -f apps/pc/.vscode/settings.json`. **297, not 296.** Comparing the
staged path set against `git ls-tree -r` is the only check that catches this;
a content-only hash comparison passes either way.

One deliberate, recorded difference: **file modes**. Upstream marks six scripts
`100755` (`.githooks/commit-msg`, `.githooks/pre-push`, `tool/check/commits.sh`,
`tool/release/discord.py`, `tool/release/notes.sh`, `tool/release/version.sh`).
This repository runs `core.fileMode = false`, so they are recorded `100644` —
which is how VREM already stores its own shell scripts. Content is untouched;
the executable bit is simply not tracked here.

---

## What VREM changes — exactly three things

Per the owner directive of 2026-10-15 (`../../PROMPT-PC-client.md`, task
**N29**). The scope fence is the product decision:

1. **The map** — Venezuela. Default view, region data, tiles.
2. **The language** — Spanish (`es-VE` first).
3. **The binding** — live data from **VREM-NET**, not from Taiwan sources.

**Add nothing. Remove nothing.** Everything else TREM-Lite ships — the alert UI,
intensity display, P/S propagation rings, report replay, audio — stays as it
is. "It would be better if…" is out of scope for this wave.

**At the time of this import, none of the three has been applied.** The tree is
TREM-Lite as upstream ships it. That is deliberate: it is the baseline the
change is measured against.

The three changes are stated by being commits. `git log -- apps/pc` is the
change log; the upstream hash above is what they are diffed against.

---

## Attribution

TREM-Lite is the work of **ExpTech Studio (ExpTechTW)** —
<ExpTech.tw@gmail.com>, <https://exptech.dev/>. AGPL-3.0 grants exactly the
right to fork, modify and redistribute this code, provided the licence is kept
and the origin is stated. Both are done:

- [`LICENSE`](./LICENSE) — upstream's AGPL-3.0, kept verbatim.
- This file, plus upstream's own README, name ExpTechTW as the origin.
- Upstream attribution **stays** in the app's about screen. A fork says what it
  is forked from.

Upstream's own credits and acknowledgements (in `README.md` §合作夥伴) name the
hardware and cloud providers who supported TREM-Lite. Those credits belong to
their work and are not ours to remove.

---

## Build evidence

Measured on this machine, 2026-10-15, from a clean `apps/pc/` (no
`node_modules` present before the run):

| Step | Command | Result |
|---|---|---|
| Dependencies | `bun install --frozen-lockfile` | **EXECUTED** — 204 packages, exit 0 |
| Web app | `bun run build:web` | **EXECUTED** — 1892 modules, built in 905 ms, exit 0 |
| Core package | `bun run build:core` | **EXECUTED** — built in 817 ms, exit 0 |
| Types | `bun run typecheck` | **EXECUTED** — exit 0 |
| Lint | `bun run lint` | **EXECUTED** — exit 0, 1 pre-existing upstream warning (`react-refresh/only-export-components` in `packages/core/src/preview.tsx`) |
| Tauri (Rust) | `cargo check --all-targets` | **EXECUTED** — `Finished dev profile in 50.53s`, exit 0 |

**Nothing is SKIPPED.** The Rust toolchain (cargo 1.97.0) and every Tauri
prerequisite were present, so the desktop side was compiled rather than
assumed. No loud-skip caveat applies to this import.

`cargo check` is the "at least compiles" bar, deliberately short of a full
`tauri build`: a release bundle with LTO and installer targets proves more than
the baseline needs, and would say nothing extra about upstream's code being
intact.

Note that `bun install` also drops per-workspace `node_modules/.bin` shims and
`tauri-build` generates `apps/desktop/src-tauri/gen/schemas/`. Both are
gitignored upstream and neither is committed — verified after building.

---

## Layout

The internal layout is upstream's, preserved:

```
apps/pc/
  packages/core/        React + MapLibre frontend, shared by desktop and web
  apps/desktop/         Tauri desktop shell (Rust: audio, HTTP proxy/cache,
                        updater, settings, window)
  apps/web/             web build (GitHub Pages)
  tool/                 commit-rule check, version and release-notes tooling
  legacy/               former Electron source, kept as a porting reference
  scripts/              data-encoding scripts
```

Commands are upstream's own; see [`README.md`](./README.md) §開發.

## Related

- The browser client and the NET data contract stay where they are — `web/` and
  `net/`. This fork does not replace them.
- `net/src/types.ts` is the contract the VREM-NET binding imports from, rather
  than re-declaring (house drift-protection pattern).