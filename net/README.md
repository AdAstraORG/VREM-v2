# VREM-NET

The spine (decision D1): one server through which all data flows, so a client
never touches an upstream. One poller per enabled source — N clients must
never become N upstream requests. Runtime: TypeScript on Bun (decision D4).
Zero npm dependencies by policy: if a feature needs a package, argue for it in
a decision file first.

## Run

```sh
bun install                 # nothing to install today; the policy thanks you
bun run src/index.ts        # live: poll registry-enabled sources, serve SSE
bun run src/index.ts --replay test/fixtures/usgs-2018-carupano.json
                            # replay a saved feed through the live path, then serve
VREM_NET_PORT=9000 bun run src/index.ts
bun test test/net.test.ts   # the spine's tests
```

## Endpoints

| Route | What |
|---|---|
| `GET /stream` | SSE — events `record` (everything ingested), `alert` (only anchor/confirm at `live`), `health` (per-source state, every 30 s). A connect sends a snapshot first. |
| `GET /records?limit=50` | Newest-first normalised records (the O1 shape). |
| `GET /health` | Per-source state machine view (O2). |
| `GET /` | Identity card. |

## Layout dependencies

Paths resolve relative to the **repository root** (`../../config/sources.json`,
`../../data/...`): run from anywhere, but keep the `VREM/` checkout intact.
The scenario runner (`scripts/scenarios.ts`, B4) additionally imports the
physics package at `../../physics/` — see `docs/legacy-plan.md` LP2 for why that
is a tool, not the hot path. It is an **in-repo** import: the physics was
relocated out of the TREM-Lite fork, and nothing of ours lives in `../repos/`.

## Deliberately not here yet

- **EMSC dialect + waveform probers + `/alerts` policy stream** — build order
  B3, next commit.
- **Persistence** — records live in memory; Phase 4's replay catalog decides
  the on-disk format (the store is the only place that will change).
- **Waveform ingest** — Phase 2, as a Python/ObsPy *sidecar* posting in (D4);
  the two waveform sources are health-tracked today, honestly `connecting`.
