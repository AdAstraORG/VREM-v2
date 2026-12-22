# VREM — Venezuela Real-time Earthquake Monitoring

<p align="center">
  <a href="https://github.com/xdfkenny/VREM-v2/actions"><img src="https://img.shields.io/badge/CI-Commit%20gate%20%2B%20Test%20suites-green.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License: AGPL-3.0" /></a>
  <a href="https://bun.sh/"><img src="https://img.shields.io/badge/Bun-1.1%2B-fbf0df.svg" alt="Bun" /></a>
  <a href="https://www.python.org/"><img src="https://img.shields.io/badge/Python-3.10%2B-3776AB.svg" alt="Python" /></a>
  <a href="https://www.rust-lang.org/"><img src="https://img.shields.io/badge/Rust-stable-dea584.svg" alt="Rust" /></a>
</p>

> If the Venezuelan government can't do it, us students and the peoples will.

**VREM** is a community-operated earthquake early-warning (EEW) monorepo for Venezuela. It runs *in companion with* official seismic agencies, deferring to authorities for official parameters while shrinking both **detection** and **delivery** blind zones through citizen sensor nodes, redundant relay infrastructure, and cross-language verified seismology.

---

## Features

- **Cross-language seismology (`physics/`)** — dependency-free ground-motion, P/S countdown, and Modified Mercalli Intensity (MMI) model implemented in both TypeScript and Rust, pinned for cross-language equivalence against golden fixtures.
- **Citizen sensor node daemon (`node/`)** — phone/device DC-offset `ShakeFilter`, Wu & Kanamori single-station on-site EEW picker (`onsite_eew.py`), SeedLink v3/v4 aggregator (`slagg`), self-characterizing noise calibration, crash-safe WAL uploader with backfill/rate-limit/revocation handling, and explicit consent gating.
- **Relay & alert network (`net/`)** — Bun-powered ingestion, P2P relay, and push delivery layer backed by versioned JSON schemas (`schemas/`).
- **Multi-surface apps (`apps/`)** — Venezuela-native `es-VE` desktop/web client (`apps/pc`, derived from TREM-Lite with local Venezuela geometry and VREM-NET bindings) and Android client (`apps/android`).
- **Installable PWA + native desktop (`apps/pc`)** — the Venezuela `/web` shell is a real installable PWA (manifest, generated service worker, offline shell, update prompt) built for browser/Android/iOS/Windows/macOS/Linux; the desktop shell is Tauri 2 using the OS webview (WKWebView, WebView2, WebKitGTK) — **no bundled Chromium per app**. Releases publish the PWA zip plus Windows, macOS and Linux installers.
- **Rust server in Docker (`server/`)** — `vrem-server` polls USGS/EMSC, normalises and correlates records, serves SSE, hosts the PWA, ingests nodes/felt and exposes native single-station EEW. Multi-arch image `ghcr.io/xdfkenny/vrem-server` with an installer bundle attached to each release.
- **Native single-station EEW (E3WS-inspired physics)** — from 3 s of 3-component P wave: P pick (STA/LTA + AIC), Pd/PGV/PGA/τc/τp/Arias/CAV, 3-component polarization for back-azimuth, magnitude from τc, hypocentral distance by inverting the calibrated attenuation, and spherical epicentre. **100 % alert accuracy on the 72-case synthetic validation grid** (strict magnitude |ΔM|≤0.5 in 60/72; large magnitudes read saturation ≥6.4 as documented); every estimate carries `magnitude_uncalibrated` and `depth_assumed`.
- **Chat alert bots (`bots/`)** — Discord/webhook alert bridge with example config (`bots/config.example.json`) and zero committed secrets.
- **Wiki (`wiki/` + ready `wiki-site/`)** — static Spanish documentation built for the `wiki.xdfke.me` subdomain (upload `wiki-site/` manually to Cloudflare Pages; never overwrite `xdfke.me`).
- **Bilingual commit-as-changelog discipline** — `.githooks/` and GitHub Actions enforce `es-VE` and `en-US` changelog entries on user-facing commits.

---

## Architecture

```mermaid
graph LR
  subgraph Field ["Citizen & Seismic Sources"]
    NODE["node/ · ShakeFilter + On-Site EEW + WAL Daemon"]
    SL["SeedLink v3/v4 · slagg"]
  end
  subgraph Core ["VREM-NET & Shared Physics"]
    NET["net/ · Ingest + P2P Relay + Push (Bun reference)"]
    RNET["server/ · VREM-NET Rust + EEW nativa + PWA host"]
    PHYS["physics/ · TS + Rust Ground-Motion & MMI"]
    SCH["schemas/ · JSON Contracts"]
  end
  subgraph Surfaces ["Alert Delivery"]
    PC["apps/pc · PWA + Tauri Desktop"]
    AND["apps/android · Mobile App"]
    BOT["bots/ · Alert Bots"]
    DOCKER["Docker · ghcr.io/xdfkenny/vrem-server"]
  end

  NODE -->|"live / backfill frames"| NET
  SL --> NET
  NET --- PHYS
  RNET --- PHYS
  NET --- SCH
  RNET --> PC
  DOCKER --> RNET
  NET --> PC
  NET --> AND
  NET --> BOT
```

---

## Repository layout

```text
apps/
  pc/                   PWA (apps/web) + Tauri desktop (apps/desktop) + shared core (packages/core)
  android/              Android mobile client
server/                 Rust vrem-server: feed pollers, SSE, PWA host, native single-station EEW
node/                   Python sensor daemon, ShakeFilter, on-site EEW picker, SeedLink aggregator, 7 test suites
net/                    Bun reference NET: relay/ingest/push and P2P networking
physics/                shared TS + Rust seismology (shaking.ts, mmi.ts, countdown.ts, seismology.rs)
bots/                   chat alert bot and config.example.json
calibration/            station history, dataset builder, and attenuation model fitting scripts
data/                   Venezuela states, municipios, stations, faults, travel-time table, replay data
schemas/                JSON Schemas for alert records, detection/node frames, felt reports, provenance
fixtures/               shared wire fixtures verified byte-for-byte across producers and consumers
probes/                 latency probes and diagnostic captures
docs/                   architecture, rust server, EEW, PWA, Docker, calibration, detection, transport specs
wiki/                   wiki Markdown source + static generator (node wiki/build.mjs)
wiki-site/              ready-to-upload static wiki for Cloudflare Pages (wiki.xdfke.me subdomain)
tool/                   verification, release, Docker bundle and replay scripts (verify.sh, release.sh)
Dockerfile              multi-stage Rust server + PWA image (multi-arch GHCR)
docker-compose.yml      one-command self-host stack
.githooks/              commit-msg and pre-push changelog gates
```

---

## Getting started

### Server in one command (Docker, PWA + API + EEW)

```bash
mkdir vrem && cd vrem
curl -fsSLO https://raw.githubusercontent.com/xdfkenny/VREM-v2/main/docker-compose.yml
docker compose up -d
# PWA + API + SSE: http://localhost:8787/  ·  health: http://localhost:8787/health
# Or use the release bundle: vrem-docker-<tag>.tar.gz → ./install.sh
```

Image: `ghcr.io/xdfkenny/vrem-server:latest` (`linux/amd64` + `linux/arm64`). Build locally with `docker build -t vrem-server:local .`.

### Installable PWA and native apps

- **PWA**: served by the server above (`/`), or unzip `VREM-pwa-<tag>.tar.gz` from a release onto any HTTPS static host; open it and use the install button.
- **Desktop** (Tauri, OS webview — no Electron/Chromium bundle): release assets for Windows (NSIS/MSI), macOS (dmg/app) and Linux (deb/rpm/AppImage).
- **Wiki**: ready static folder at [`wiki-site/`](wiki-site/) — upload its contents to Cloudflare Pages on the **`wiki.xdfke.me` subdomain** (not `xdfke.me`).

### Prerequisites for development

| Tool | Version | Used for |
|---|---|---|
| Python | 3.10+ | `node/` sensor daemon, calibration, and test suites |
| Bun | 1.1+ | `net/`, `physics/`, and `apps/pc/` (PWA + Tauri frontend) |
| Rust (`rustc` / `cargo`) | stable | `physics/seismology.rs` twin and `server/` (vrem-server) |
| Node or Bun | — | zero-dependency wiki generator (`node wiki/build.mjs`) |
| Docker | optional | build/run the all-in-one server image |

### Clone and enable commit hooks

```bash
git clone https://github.com/xdfkenny/VREM-v2.git && cd VREM-v2
git config core.hooksPath .githooks    # enable the bilingual commit-as-changelog gate
```

---

## Development

Every user-facing commit carries a bilingual changelog entry (`es-VE` and `en-US`) as documented in [`commit.md`](commit.md).

| Area | Command |
|---|---|
| Node daemon & DSP (7 suites) | `python node/run_all.py` |
| Shared physics (TS) | `cd physics && bun test` |
| Shared physics (Rust) | `cd physics && bun run test:rust` |
| Rust server + native EEW | `cd server && cargo test --locked -- --nocapture` |
| Build installable PWA | `cd apps/pc && bun install --frozen-lockfile && bun run --filter @trem/web build` |
| Build wiki static site | `node wiki/build.mjs` → `wiki-site/` |
| Network relay (`net/`) | `cd net && bun test` |
| Full verification script (now includes `server`) | `bash tool/verify.sh` |

### Iterating on the Rust server

```bash
cd server
cargo run -- --root .. --replay ../net/test/fixtures/usgs-2018-carupano.json --no-poll --port 8787
# POST /eew/estimate, GET /eew/info, GET /stream, GET /records, GET /health
```

See [`docs/server-rust.md`](docs/server-rust.md) and [`docs/eew-native.md`](docs/eew-native.md).

---

## Documentation

- **Wiki (es-VE)**: [wiki.xdfke.me](https://wiki.xdfke.me/) — source in [`wiki/content/`](wiki/content/), ready static output in [`wiki-site/`](wiki-site/).
- [`docs/server-rust.md`](docs/server-rust.md) — Rust VREM-NET, endpoints, Docker deployment and release bundles.
- [`docs/eew-native.md`](docs/eew-native.md) — single-station EEW math, API, validation metrics and limits.
- [`ARCHITECTURE.md`](ARCHITECTURE.md) — layer model, upstream TREM mapping, and system boundaries.
- [`ROADMAP.md`](ROADMAP.md) — build phases and milestones.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) & [`commit.md`](commit.md) — contributor workflow and bilingual commit format.
- [`docs/`](docs/) — deep dives on detection, ground motion, noise characterization, P2P relay, audio alerting, and felt reports.

---

<p align="center">
  <sub>VREM · Community-operated earthquake early warning for Venezuela. Ad Astra.</sub><br><br>
  Derivative of the open-source <a href="https://github.com/ExpTechTW">TREM</a> stack (ExpTech Studio). Licensed under <a href="LICENSE">AGPL-3.0</a>.
</p>
