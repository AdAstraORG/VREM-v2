# `server/` — VREM-NET in Rust + Docker

`server/` is the production VREM-NET for the Docker image and compiled server
releases. It is a single Rust binary (`vrem-server`) with three crates-worth of
logic in one workspace:

| Module | What it does |
|---|---|
| `server/src/feed.rs` | USGS/EMSC GeoJSON → v3 `AlertRecord` (dialects, scoping, magnitude precedence, depth=10 flag) |
| `server/src/config.rs` | Loads `config/sources.json`, `data/region/venezuela.json`, GeoJSON state polygons + municipios, and `config/nodes.json` |
| `server/src/store.rs` | In-memory record store: same-source updates (keeps `record_id`), cross-source correlation merge, age suppression, node detection records |
| `server/src/server.rs` | HTTP/1.1 + SSE server, pollers, `/eew/*`, `/ingest/node`, `/felt`, static PWA host |
| `server/src/http.rs` | Blocking request parser + response writer (no async runtime) |
| `server/src/attenuation.rs` | Exact mirror of `physics/shaking.ts` / `physics/seismology.rs` constants and MMI mapping |
| `server/src/eew_math.rs` | Native single-station EEW (see `docs/eew-native.md`) |
| `server/src/timeutil.rs` | UTC ISO-8601 ↔ epoch ms without chrono |

Dependencies: `serde`, `serde_json` and `ureq` (rustls, no OpenSSL). The HTTP
server itself is `std::net::TcpListener` + threads; SSE connections use an
`mpsc` channel per subscriber and a 15 s heartbeat. No Bun/Node is required at
runtime.

## Run

```bash
cd server
cargo test --locked -- --nocapture
cargo run -- --root .. --port 8787                     # live pollers
cargo run -- --root .. --replay ../net/test/fixtures/usgs-2018-carupano.json --no-poll
```

CLI flags: `--port`, `--host`, `--root`, `--web-dir`, `--replay <geojson>`,
`--no-poll`. Environment equivalents: `VREM_NET_PORT`, `VREM_NET_HOST`,
`VREM_ROOT`, `VREM_WEB_DIR`, `VREM_NO_POLL`, plus the EEW calibration knobs
`VREM_EEW_PGA_LOG10_BIAS`, `VREM_EEW_DISTANCE_SCALE`, `VREM_EEW_MAG_BIAS`.

If `VREM_WEB_DIR` is absent, `apps/pc/apps/web/dist` and `./web` are tried in
that order; when no PWA bundle is present `/` returns the JSON identity card.

## Endpoints

| Route | Notes |
|---|---|
| `GET /` | PWA `index.html` if a web dir is mounted, else JSON identity |
| `GET /health` | `{ok, server, version, booted_at, sources:[...], eew}` |
| `GET /records?limit=50` | Newest-first O1 records |
| `GET /stream` | SSE snapshot (up to 50 records + health) then `record`, `alert`, `health`, `detection` |
| `GET /alerts` | SSE alert-only stream |
| `POST /eew/estimate` | Native single-station EEW (also `/eew/analyze`) |
| `GET /eew/info` | Method/model metadata + accepted body schema |
| `POST /ingest/node` | Validated node frame; registered nodes' `detections[]` become `community-detection` records on SSE `detection` |
| `GET /node/health`, `/node/observations` | Minimal Rust-side views (full node buffer lives in Bun `net/`) |
| `POST /felt`, `GET /felt/aggregate` | Felt report ingest (never an alert) + basic totals |
| `GET /data/*.json` | Static geography for the PWA map |

Static caching: hashed `assets/*` are `immutable`, `sw.js`/`index.html` are
`no-store`, `/data/*.json` is 5 min.

## Differences from the Bun reference NET (`net/`)

The Bun NET remains the full reference implementation and pins the contract with
the schema suite. The Rust server covers the production container path. Not yet
ported 1:1 to Rust: P2P gossip relay (`net/p2p`), ntfy push publisher
(`net/push`), full per-municipio decayed felt aggregation, and the full node
buffer/clock-suspect state machine. Those remain available in `net/` and share
the same record/SSE wire shapes.

## Docker and releases

- `Dockerfile`: three stages (Bun PWA build → Rust release build → Debian slim
  runtime, non-root uid 10001, healthcheck via `curl /health`). Multi-stage
  uses `Cargo.lock --locked` for reproducible Rust dependency resolution.
- `docker-compose.yml`: `ghcr.io/xdfkenny/vrem-server:latest`, port 8787,
  healthcheck, `no-new-privileges`.
- `docker/install.sh`: one-command installer written into the release bundle.
- `tool/release/docker-bundle.sh <tag>`: builds
  `vrem-docker-<tag>.tar.gz` + `.sha256`.
- `.github/workflows/docker.yml`: builds and pushes `linux/amd64` and
  `linux/arm64` images to GHCR (`latest` on main, `<version>` / `<major>.<minor>`
  / `sha-<short>` tags) and attaches the installer bundle to `v*` releases.
- `.github/workflows/artifacts.yml`: builds the PWA zip and Tauri desktop
  installers for macOS (aarch64/x86_64), Linux (x86_64/arm64) and Windows
  (x64/arm64/ia32) into the draft release.

## Verification evidence

```text
$ cargo test --manifest-path server/Cargo.toml --locked
15 tests (attenuation mirror, EEW feature/pick tests, 72-case synthetic EEW
accuracy grid, feed fixture normalisation, store update/merge, replay + health)
```

The binary is smoke-tested against `net/test/fixtures/usgs-2018-carupano.json`:
`/records`, `/health`, `/stream` snapshot and `/eew/info` all answer with the
normalised Carúpano record (M 7.3, `venezuela-offshore`, Sucre, `mww`).
