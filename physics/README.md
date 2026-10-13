# `VREM/physics/` — the shared seismology

Ground-motion estimation and intensity translation: the maths that turns an
earthquake into "how hard will the ground shake *here*, and what do we tell
someone about it". Shared by the NET (offline tooling today, the alert path
later) and by any shell that has to draw it.

**It has no runtime dependencies.** TypeScript, `bun:test`, and one
dependency-free Rust file. No npm packages, no cargo, no Tauri.

## Provenance — where this came from, and why it is here

Every file below was **relocated verbatim** out of the TREM-Lite fork in
`../repos/TREM-Lite` (originally committed there as `e709c56
feat(domain): add the VREM ground-motion and MMI modules` on a branch, never on
`main`, never pushed). The fork has since been reverted to pristine — see the
move's commit message for the hash.

| Here | Came from |
|---|---|
| `shaking.ts` | `repos/TREM-Lite/packages/core/src/domain/vrem/shaking.ts` |
| `countdown.ts` | `repos/TREM-Lite/packages/core/src/domain/vrem/countdown.ts` |
| `mmi.ts` | `repos/TREM-Lite/packages/core/src/domain/vrem/mmi.ts` |
| `seismology.rs` | `repos/TREM-Lite/apps/desktop/src-tauri/src/seismology.rs` |
| `test/*` | `repos/TREM-Lite/packages/core/tests/vrem/*` |

**Why not leave it in the fork?** Four reasons, all of which still hold:

1. `../repos/` is **read-only reference** (`.workbuddy-ai/memory/MEMORY.md`).
   The work being uncommitted there was the rule working, not an accident.
2. Committing Venezuela physics onto the fork's `main` **recreates the
   divergence `../CONTEXT.md` deliberately escaped** — every future
   `git fetch upstream && git merge` would then have to reconcile our code
   against theirs, forever.
3. **Our gates never see it.** CI and the commit-as-changelog gate live in
   `VREM/`; code in `repos/` is exercised by *upstream's* CI and never appears
   in our release notes.
4. **Nothing consumes it there.** The app core (N4) has not been rebuilt yet,
   so a home inside the Tauri crate is two milestones early.

`seismology.rs` moved with the rest even though it is Rust, because it is the
**verification twin** of `shaking.ts` and is dependency-free: `rustc --test`
compiles and runs it in about a second, with no cargo and no GUI toolchain
(`cargo test` compiles the whole Tauri tree and has been observed
stack-overflowing inside `tao`). Keeping it beside its JS twin is the entire
point of having the same model written twice.

## Layout

```
physics/
├── shaking.ts        Wu et al. PGA attenuation + the PGV branch above shindo 4.5
├── countdown.ts      P/S travel times (iasp91 table) + predicted intensity at a point
├── mmi.ts            JMA shindo index → Mercalli modificada, and the alert tiers
├── seismology.rs     the Rust twin of shaking.ts, asserting the same fixtures
└── test/
    ├── attenuation.test.ts         behaviour + the "countdown and map agree" regression
    ├── attenuation-golden.test.ts  JS side of the cross-implementation check
    ├── corpus.ts                   fixture parser (kept apart from the generator)
    ├── gen-golden.ts               the only writer of the golden file
    └── fixtures/*.tsv              the shared contract, read by both languages
```

## Run it

```sh
bun test                # 44 tests — the JS side
bun run test:rust       # 13 tests — the Rust twin
bun run golden          # regenerate the golden values (only when the model changes)
```

`test:rust` runs the binary through `bash -c` because bun's script shell does not
resolve an extensionless `./seismology-test` to the `.exe` on Windows.

> **Known drift — `bun run golden` will dirty the tree, cosmetically.**
> `test/gen-golden.ts` still carries an *older* header string than the one
> committed in `test/fixtures/attenuation-golden.tsv`, so regenerating rewrites
> those three comment lines. The **20 numeric rows are byte-identical** —
> verified during the move — so this is prose, not physics. Both headers also
> name pre-move paths. Deliberately left alone: fixing a generator's output is a
> behaviour change, and the move is a relocation. Filed as `N9` in
> `../../TASKS.md`. Diff the non-`#` lines, not the file.

## What is deliberately *not* here

- **`int_to_string`** from TREM-Lite's `domain/utils.ts`. It returns CWA
  Japanese labels (`5弱`, `6強`, `7級`) — Taiwan residue. Venezuela publishes
  Mercalli; `mmi.ts` is the only module allowed to name an intensity.
- **The CWA half-step *labels*.** `countdown.ts` carries a local copy of
  `intensity_float_to_int` for its numeric bucket only, with a note saying so.
- **Anything app-shaped.** No React, no map, no colours. `mmi.ts` exposes the
  level and the tier decision; the shell decides what to draw.

## Caveats that travel with this code

- **Not calibrated for Venezuela.** The JMA site-amplification term is pinned at
  `1.0` (there is no public Vs30 grid, and almost no strong-motion network), so
  the absolute value is an order-of-magnitude estimate. The *relative* pattern
  across the map is what the model is good at. The honest route to a calibrated
  table is fitting DYFI-style felt reports collected from users — see
  `../ROADMAP.md`.
- **`shindo` is JMA's index, not Mercalli's.** The two scales are not
  interchangeable. The `INDEX_TO_MMI` table in `mmi.ts` is monotonic and aligned
  on the descriptive bands, and says so in its header.
- **An official intensity overrides the model.** When FUNVISIS or Protección
  Civil publish one, it replaces this estimate rather than being averaged into it.

## A note on the fixture headers

`test/fixtures/*.tsv` carry a generated header naming the *upstream* paths they
were generated from (`packages/core/tests/gen-golden.ts`, etc.). Those strings
are **historical provenance and are deliberately left byte-identical** — the
golden file is the contract between the two implementations, and rewriting it to
make a comment tidier would defeat the one artefact that proves the move changed
no numbers.
