# `web/` — the map view (N4)

The first thing a person actually opens. It consumes **VREM-NET**'s `/stream`
read-only and answers one question: *what is happening right now, and how much
of it should I believe?*

> **Platform: web.** `es-VE` first, `en-US` fallback. No tile provider. No
> framework. One runtime dependency (`maplibre-gl`).

---

## Run it

Two processes. The NET must be up before the client is useful, though the
client starts and states honestly when it is not.

```sh
# terminal 1 — VREM-NET (:8787)
bun run net/start

# terminal 2 — this client (:8080)
cd web
bun install          # once: installs maplibre-gl
bun run start        # bundles src/, serves, proxies to the NET
```

Then open <http://localhost:8080>.

Two environment variables, both defaulted:

| Variable | Default | Meaning |
|---|---|---|
| `VREM_NET_ORIGIN` | `http://127.0.0.1:8787` | Where VREM-NET is. |
| `VREM_WEB_PORT` | `8080` | Where this client listens. |

With a fixture feed, so there is something to look at:

```sh
bun run net/replay <geojson>    # in net/
```

Tests: `bun test` inside `web/` — **97 tests**, no browser needed.

---

## What it does, and the decisions behind each part

### `es-VE` first, `en-US` second — and *not* sniffed

`docs/legacy-fit.md` §3.2 records why the legacy `i18n.tsx` was thrown away: its
locales were `zh-TW | zh-CN | es` and its fallback pointed at **zh-TW**. The
direction is the product, so this client rebuilds it rather than configuring it:

- `Locale` is a closed union of exactly two values. Nothing to drift toward.
- Every entry is a **pair**, `[es, en]`, in that order. The compiler rejects an
  entry that is not a pair, so a translation cannot be added without its
  counterpart.
- The default is `es-VE` **unconditionally**. It is *not* inferred from
  `navigator.language`: a Venezuelan on an English-locale phone must still be
  handed Spanish first, because Spanish is this app's own language, not a
  preference to be discovered by sniffing. `en-US` is a switch someone presses.

`i18n.test.ts` checks the direction three ways: every key present and non-empty
in both languages, placeholder names matching across the pair, and no two sides
accidentally identical (with a named, justified allowlist — a permissive
regex would hide the next accidental duplicate).

### Staleness is impossible to miss

This is the part the brief says must not be skipped, and it is built in four
independent places so no single failure hides it:

1. **A full-width state bar**, always at the top, never collapsed. The badge is
   a whole word in a bordered box — `CONECTANDO` / `EN VIVO` / `DATOS
   RETRASADOS` / `SIN ENLACE` — never a coloured dot, because a dot is the first
   thing missed on a phone at 3am.
2. **The age of the freshest record, printed in every state.** Not a heading:
   the number itself. A person deciding whether to trust the map needs it.
3. **The map changes appearance.** `data-feed` on `<body>` dims and desaturates
   every marker when the feed is not live. Stale data stays *readable* — it just
   can never be mistaken for current.
4. **The degraded banner** from `docs/health-model.md` rule 3, computed with the
   same predicate the NET uses to gate alerts (`mayTrigger`): no `anchor` or
   `confirm` source `live` ⇒ *fuentes oficiales con retraso*. A `verify` source
   never lifts it, whatever its state — R1818's ~1 h and IU.SDV's quietude are
   not anchors.

The client's own link state reuses the server's four states rather than
inventing its own vocabulary, and is **monotone in silence**: it only walks
toward worse and recovers on genuine new data. A badge that flickers teaches
people to ignore it, and ignoring the badge is the failure this project exists
to prevent.

Two thresholds, both named in `stream.ts`:

- `LIVE_AFTER_MS = 45 s` — one missed tick of slack against the NET's 30 s
  health tick.
- `OFFLINE_AFTER_MS = 180 s` — six ticks, after which VREM stops counting.

**Judging staleness on the age of *any* frame, not on records.** A quiet day
produces no `record` frames at all; a client that called that stale would turn a
healthy feed red within a minute of boot. There is a regression test for
exactly that.

### Snapshot then deltas, without duplicating records

The NET writes up to 50 `record` frames with `meta.snapshot`, then `health`,
then deltas (`net/src/index.ts`). Two consequences:

- **The snapshot is a cap, not a census.** It is `.slice(0, 50)` of a store
  that may hold more, so it can never *replace* local state — a reconnect that
  cleared on the snapshot would silently delete history.
- **`record_id` is the key.** The NET's own store keeps the original
  `record_id` across an update *and* across a cross-author merge
  (`net/src/store.ts`), so believing the server's identity makes a record that
  arrives in the snapshot and later as a delta land once. No client-side
  identity is invented.

Reconnect is exponential backoff with **full jitter** and a 30 s ceiling, with
the socket closed and recreated rather than left to `EventSource`. Two reasons:
`EventSource` gives no control over the delay and stops permanently on an HTTP
error; and decision D1 says N clients must never become N upstream requests, so
every tab that dropped at the same instant must not return in lockstep.

### Provenance on every value

Every row in the detail panel carries a chip. `measured` / `source` / `model`,
and **`model` is dashed and italic** with its `model_ref` beside it, so a
prediction cannot be mistaken for a measurement even at a glance.

- Magnitude, origin time, epicentre, place → `source`, stamped with the
  `source_id` that published it.
- **A depth of exactly 10 km is stamped `model`, not `source`.** USGS' 10 km is
  a fixed default, not a measurement; `net/src/normalise.ts` flags it as
  `depth_constrained` for precisely this reason, and the client does not let it
  masquerade.
- Predicted MMI and PGV → `model`, `wu-attenuation@2-ve`, stamped
  **calibrated `partial`** (N18): fitted for Venezuela over `R_hypo ≥ 72 km`,
  with the uncalibrated remainder — the PGA branch and the near field — stated
  **on the same panel, in every state**.

`record.derived` is rendered generically, preserving whatever stamp each entry
carries. It is empty on everything the NET produces today
(`normalise.ts` writes `derived: {}`), and that is stated as a line of text
rather than left as a blank box — a blank panel reads as "nothing here" when
the truth is "nothing derived, and here is the one number that was".

### Two intensities, because they answer different questions

- **The event's own peak**, at the epicentre. This colours the map marker and
  the list row. It does **not** depend on whether a viewer point is set —
  intensity colour gated behind "have you given me your position yet?" would
  mean the map shows five grey crosses and no information at all until someone
  opts in.
- **The intensity at your point**, in the detail panel, with the measured
  distance to the epicentre drawn on the map as a dashed line labelled in km.

### Intensity: three colours, not twelve — plus a shape for each

`physics/mmi.ts` is the only module allowed to name an intensity, and Mercalli
is the only scale. The thresholds are `DEFAULT_TIERS` from that module; this
client does not re-declare or let the reader move them (`PRODUCT.md` asks for
small controls, not a settings drawer).

Colour encodes the **tier**, not the level. Twelve steps would spend the eye's
discrimination on precision the Wu et al. model does not have — `physics/README.md`
is explicit that the absolute value is order-of-magnitude and only the relative
pattern is good. So the exact level travels as text and marker size.

Six classes, and the split below MMI IV matters:

| class | levels | why it is separate |
|---|---|---|
| `not-felt` | 0 (`—`) | `mmi.ts`'s own em-dash "no data" marker |
| `felt` | I–III | **felt**, below the notice level |
| `soft` | IV | notice |
| `alert` | V+ | protective action |
| `unknown` | — | no estimate computable |
| `cancelled` | — | withdrawn by the source |

`alertTier`'s `none` means *"not worth a notice"*, which is **not** the same as
*"nobody felt it"*. MMI III is "perceptible en interiores; vibración leve" —
people did feel that. Collapsing 0–III into one "not felt" class would
understate a real earthquake, which is the same category error as labelling a
Venezuelan reader with a Japanese index: the screen asserting something the
scale does not say, in the direction that makes a felt event look like a
non-event. I wrote it the wrong way first and the browser pass caught it.

Every class has a distinct **shape** as well as a colour — `ring`, `dot`,
`half`, `disc`, `cross`, `strike` — and `intensity.test.ts` fails the build if
any two classes share one or if a class lacks a text label. `PRODUCT.md` forbids
colour-only signalling; the pairing is enforced, not merely intended.

The four hues are presentation only. There is no published Mercalli colour
table to copy, and pretending one exists would be worse than choosing openly;
the legend says so, and they are never used to compute anything.

### The basemap is this repository's own geography

`data/world.json` (Natural Earth 110 m) plus `data/ve-states.json` and
`data/ve-municipios.json` (geoBoundaries ADM1/ADM2) are already here, all
public-domain. The MapLibre style is built from them as inline GeoJSON:

- **No tile provider.** No API key, and no attribution owed to a third party.
- **No network dependency for the basemap at all.** `D:\dev\vrem-monitor\web`
  needed a three-tier degradation (remote style → `localStorage` last-good →
  blank) precisely because its basemap came from OpenFreeMap. This client does
  not need that ladder, because its basemap *is* the repo: one fetch of a local
  file replaces three tiers. **That is my answer to the optional question in the
  brief — the degradation machinery is unnecessary here, and I did not
  implement it.**
- **No glyphs endpoint.** The repo's geography carries no labels and MapLibre
  can only draw text from a glyphs server, so the style declares no `glyphs`, no
  `sprite`, and no `symbol` layer at all. State names are DOM markers instead,
  which also lets them use the app's typography and `lang`.

`style.test.ts` asserts every source is inline GeoJSON, that no layer or source
references a URL, and that there is no symbol layer — the offline argument as
executable assertions rather than a comment.

Land and water are separated by ~12/100 of HSL lightness. They started ~4 apart
and the coastline was **unreadable** — the map looked empty when the geography
was in fact drawn correctly. On a screen whose job is "where did it happen", an
unplaceable map is a broken map, so the gap is asserted in a test.

### A scale bar, always

`ScaleControl` (metric) is permanent, and the distance from your point to a
selected epicentre is drawn as a measured line labelled in km rather than
implied by proximity. The anti-reference is a visualisation that hides scale,
units and connection state.

### Markers are DOM, not `circle` layers

Three requirements a circle layer cannot meet: colour paired with shape and
text; per-marker keyboard focus and activation (an earthquake list is read by
screen readers and by people who cannot aim); and labels without a glyphs
endpoint. The cost is one DOM node per visible record — bounded by
`MAX_RECORDS` — and it buys accessible, inspectable markers.

---

## Gaps found in VREM-NET's data

Reported rather than worked around silently. None of these block the client,
and none of them are fixed here: `net/**` is read-only to this task.

1. **The stream carries no server-instance identity.** Nothing on `/stream`
   identifies which NET process produced it, so after a restart the client
   cannot tell the new snapshot from the old one and would draw the previous
   boot's earthquakes beside the new ones under a green badge.
   *Workaround:* the client probes `GET /health` for `booted_at` on every
   reconnect and clears the record set if it changed. That endpoint *does*
   identify the instance, which is what makes it sufficient.
   **Suggested fix:** put an instance id (or `booted_at`) in the `/health` SSE
   frame, or as a field on the snapshot envelope.

2. **No CORS headers.** `Bun.serve` in `net/src/index.ts` sends no
   `Access-Control-Allow-Origin`, so a browser client served from any other
   origin could not read `/stream` at all.
   *Workaround:* `web/serve.ts` proxies `/stream`, `/alerts`, `/health` and
   `/records` same-origin, which needs no change to the NET.
   **Suggested fix:** either send CORS headers, or document in `docs/` that
   clients must be same-origin with the NET.

3. **`derived` is always `{}`.** `normalise.ts` writes `derived: {}` for every
   record, so nothing the NET publishes carries a provenance-stamped derived
   value. The client therefore computes the predicted MMI itself using the
   shared `physics/` model, which is the correct division today — and stamps it
   `model`, because a number VREM computed is not a number an authority
   published. The schema's worked example
   (`data-model.md`: `predicted_pga_gal` with a `provenance` block) is not yet
   realised on the wire.
   **Suggested fix:** once D3's prediction path lands server-side, populate
   `derived` with the same `model_ref` the client uses (`wu-attenuation@2-ve`) so
   the two agree rather than diverging.

4. **No cancellation reason, and no tombstone semantics on the wire.**
   `status: "cancelled"` arrives but with nothing explaining *why*. The client
   shows the cancellation and names it as a withdrawal, which is honest, but a
   reader would want "the agency deleted this from its catalogue".

5. **`latency.sample_age_ms` is `null` for the event catalogues.** The
   health-model decomposes latency into transit / hold / **sample age** and calls
   that out as the difference between "the source is slow" and "we are slow";
   for USGS and EMSC the third term is null, so the panel says so rather than
   omitting it. Not a client defect; a data-completeness note.

6. **`nearest_state_km` is `0` for an in-state epicentre**, which reads as a
   geocoder bug ("nearest state, 0 km"). The client distinguishes the two cases
   and prints "en *Estado*" instead. The NET could round or null it, but 0 is
   arguably the honest value and only the wording is wrong.

---

## Deliberately left out

Each of these is a real decision, not an omission of time.

- **Audio, vibration, full-screen takeover.** `mmi.ts` computes an `AlertTier`
  and `messages.ts` in the legacy estate already holds correct `agáchate,
  cúbrete y agárrate` strings, but a 3am full-screen override is the delivery
  layer's job (N-something), not the map's. This client states intensity; it
  does not grab the phone.
- **`/alerts` (alert-only stream).** The client subscribes to `/stream`, which
  carries `alert` frames anyway. A second socket would be a second thing to
  reconnect and keep healthy.
- **Timezone-aware display per viewer.** Times are shown as **UTC plus
  Caracas (UTC−4)** — no DST, so a fixed offset is exact. Per-viewer timezone
  selection is a settings feature this screen does not need.
- **Realtime felt reports, `box.json`, waveform ingest.** Phase 2 assets;
  `data/README.md` says so and adopts them with the layer that consumes them.
- **A basemap degradation ladder.** Unnecessary — see above. No remote style,
  no `localStorage` cache, no blank-style tier.
- **Clustering.** Up to 500 DOM markers, diffed by `record_id`, is not a
  performance problem at this scale. Clustering would also hide individual
  events, which on this screen is worse than a crowded map.
- **Service worker / PWA.** It is the right answer for a real deployment and
  the wrong thing to add without knowing the hosting model.
- **User-configurable alert thresholds.** `mmi.ts` says plainly that someone in
  Caracas fills them in for their own house. That is a settings screen, and the
  register asks for small controls on *this* screen.

---

## Layout

```
web/
├── serve.ts            dev server: bundles, serves, proxies to the NET
├── package.json        one dependency
├── public/
│   ├── index.html      the static skeleton
│   ├── app.css         the stylesheet
│   └── app.js          build artefact (gitignored)
└── src/
    ├── types.ts        wire types imported from net/, not re-declared
    ├── i18n.ts         es-VE first, en-US fallback, enforced by the compiler
    ├── stream.ts       /stream, reconnect, snapshot-then-deltas, four states
    ├── model.ts        records, freshness rollup, degraded mode, provenance
    ├── intensity.ts    the colour/shape/legend vocabulary
    ├── style.ts        the MapLibre style, built from data/
    ├── map.ts          the map surface
    ├── main.ts         DOM wiring
    └── *.test.ts       97 tests
```

**Record and health types are imported from `net/src/types.ts`, not
re-declared.** The schemas under `schemas/` stay the normative contract; the TS
types exist so drift is a compile error rather than a runtime surprise on a
screen whose whole job is to be trustworthy.

## Tests

`bun test` in `web/` — 97 tests, no browser:

| file | what it protects |
|---|---|
| `i18n.test.ts` | the locale **direction**, key parity, placeholder parity, no zh residue |
| `stream.test.ts` | named-SSE dispatch, frame narrowing, the four states, backoff, reconnect |
| `model.test.ts` | dedup by `record_id`, worst-source freshness, degraded mode, restart detection, model stamping |
| `intensity.test.ts` | Mercalli not shindo, tier boundaries, colour **and** shape per class |
| `style.test.ts` | in-repo basemap, no URLs, no symbol layers, land/water legibility |
| `wire.test.ts` | every DOM id and i18n key `main.ts` uses actually exists |

Verified against a running VREM-NET in a real browser as well: the map paints,
markers render, the language switch is complete, and killing the socket walks
the badge `live → stale (45 s) → offline (180 s)` with the explanation
following it each time.

## Not production-ready

`serve.ts` is a **development** server: no TLS, no compression config, no
rate limiting. Production needs a real reverse proxy in front of both this and
the NET, which is also where the CORS question in the gap list gets settled
properly.

## Frentes de onda y área sentida (`src/fronts.ts`)

Para cada evento fresco (< 5 min) el cliente dibuja los frentes P (azul) y S
(rojo) — el radio donde cada onda llega *ahora mismo*, invertido por
bisección de la tabla iasp91 (`physics/countdown.ts`) — y para cada evento
de la última hora, el círculo de área sentida: el radio donde el modelo
calibrado predice MMI IV, invertido de `predictAt` (la misma función que
lee el panel de detalle: el mapa y el panel no pueden discrepar). Los
anillos son arribos del MODELO (iasp91 promedio), no mediciones — la
sacudida observada llega con los nodos de Phase 2.
