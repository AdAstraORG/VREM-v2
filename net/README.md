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
bun test                    # spine + node ingest
```

## Endpoints

| Route | What |
|---|---|
| `GET /stream` | SSE — events `record` (everything ingested), `alert` (only anchor/confirm at `live`), `health` (per-source state, every 30 s). A connect sends a snapshot first. |
| `GET /records?limit=50` | Newest-first normalised records (the O1 shape). |
| `GET /health` | Per-source state machine view (O2). |
| `POST /ingest/node` | Community sensor node frames ([`docs/node-transport.md`](../docs/node-transport.md)). One batched JSON document per POST; every refusal carries a machine-readable `reason`. |
| `GET /node/health` | Per-node health, trust tier, NET-measured clock offset, and reconstructed outage spans. |
| `GET /node/observations?node_id=` | Decimated observations plus a `coverage` of `measured` or `unknown` — there is no `quiet`, because a node that stopped reporting says nothing about the ground. |
| `GET /` | Identity card. |

## Environment

| Variable | Default | What |
|---|---|---|
| `VREM_NET_PORT` | `8787` | Listen port. |
| `VREM_NODES_PATH` | `config/nodes.json` | Node registry. Absent ⇒ **zero registered nodes**, so every frame lands in `unregistered` quarantine: retained with full provenance, never in the record store. |
| `VREM_NODE_SILENT_AFTER_S` | `300` | Seconds of silence before a node reads `stale`. Retunable for a node on a slow or metered link. |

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
  the on-disk format (the store is the only place that will change). Node
  observations and the node health log are in-memory for the same reason; the
  health log's *append-only shape* is chosen now so persistence is a sink swap.
- **Waveform ingest** — Phase 2, as a Python/ObsPy *sidecar* posting in (D4);
  the two waveform sources are health-tracked today, honestly `connecting`.
- **`config/nodes.json`** — the registry the ingest endpoint reads. It is data,
  not code, but `config/**` was read-only for the wave that built this endpoint,
  so the loader treats its absence as zero registered nodes. Until it exists,
  nothing a node sends can reach the record store.
- **Node cross-corroboration** — the contract (`docs/node-transport.md` §3) and
  the comparison (`src/corroborate.ts`) are implemented; the **energy axis** is
  not. The probers reach the reference but its payload is Steim-2 MiniSEED with
  no ASCII route (`probes/r1818-dataselect-probe.json`), so the prober is the
  *availability* source and never the *energy* source. The energy axis is a port
  (`ReferencePort`) for the D4 Python/ObsPy sidecar; until it is wired, every
  report reads `not-measurable` **with its reason stated** — never a silent
  "0 events". A report is data; promotion to `trusted` stays a human registry
  edit.
