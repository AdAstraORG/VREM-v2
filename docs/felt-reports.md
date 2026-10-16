# Felt reports — "¿Lo sentiste?"

**The cheapest sensor is a person.** Phase 2's nodes measure the ground; a felt
report records what the ground *did to someone*. Both are observations, and the
community flywheel in `../CONTEXT.md` needs both: between stations there are
always people, and a report costs one tap.

This document settles the contract before the code: the record (§1–2), the
privacy stance (§3), the abuse stance (§4), the aggregation method (§5), and
the wire (§6). The implementation is `net/src/felt.ts` (+ the pure aggregation
in `net/src/felt-aggregate.ts`), the client control in `web/src/felt.ts`, and
the record shape in [`schemas/felt-report.schema.json`](../schemas/felt-report.schema.json).

`physics/mmi.ts` predicted this lane before Phase 3 existed: "the honest route
is ... fit against DYFI-style felt reports collected from users". These are
those reports.

---

## 1. What one report is

One `POST /felt` carries one report — the submission document of
`felt-report.schema.json`:

| field | required | content |
|---|---|---|
| `schema_version` | yes | `1`. Bump, never bend (`docs/data-model.md`). |
| `nonce` | yes | uuid the **client** generates per report. It is the idempotency key (§6) and the report's identity everywhere. |
| `client_id` | yes | uuid, stable per browser (`localStorage`). Self-claimed rate-limit identity; not PII (§4). |
| `felt_at_utc` | yes | When it was felt — see the honesty note below. |
| `intensity` | yes | One of six **MMI bands** (§2). |
| `location` | no | `{latitude, longitude}`, as precise as the browser has. **Never stored** (§3). |
| `event_record_id` | no | An O1 `record_id` from `/stream` the reporter links the report to. Optional: **reports also matter without an event.** |
| `comment` | no | Free text, ≤ 280 characters. Public by nature (§4). |

`felt_at_utc` is the **submission instant**. The form does not ask "when was
it?" because a remembered time is a fabrication whose error bar is larger than
the aggregation decay; the honest claim a reporter can make is "I felt it, and
I am telling you now". Arrival is stamped separately by the NET's clock
(`received_at_utc`) and nothing the client sends can move it — the same rule
as node frames (node-transport.md §5).

### Why a felt report is *not* an O1 alert record

`alert-record.schema.json` reserves `kind: "felt-report"`, written before this
lane settled. On settling: the reservation stays reserved, and this lane does
**not** use it. A felt report has no origin time, no magnitude, and usually no
depth; forcing one into the alert record means `event.location.depth_km` and
`event.magnitude` must either lie or be made optional — and making them
optional reshapes the record for every other consumer, which is exactly what
"the shape is versioned, not stretchable" forbids. A felt report is its own
record (this schema), carried on the wire in its own named envelope (§6). If a
future record kind wants to say "this event's intensity, confirmed by N felt
reports", that is a *derived* O1 record and a different decision.

---

## 2. Observed intensity is MMI **bands**, not levels

A citizen cannot self-assess MMI VII vs VIII; a single level would be false
precision collected at the source. Six bands, and the mapping — stated here,
in the schema's `intensity.description`, and as the one table the code runs
(`FELT_BAND_MMI` in `net/src/felt-aggregate.ts`):

| band | MMI | register |
|---|---|---|
| `not-felt` | I | No lo sentí / Not felt |
| `weak` | II–III | Débil / Weak — hanging objects sway |
| `light` | IV–V | Leve / Light — felt indoors, sleepers wake |
| `moderate` | VI–VII | Moderado / Moderate — objects fall, plaster cracks |
| `strong` | VIII–IX | Fuerte / Strong — damage to weak buildings |
| `severe` | X–XII | Severo / Severe — widespread damage |

Bands are ordinal. The aggregation's median is a band, never a number (§5).

---

## 3. Privacy stance — **municipio-level, decided for coarse**

The precise coordinates are used **once** and never stored: the NET resolves
the nearest municipio centroid from `data/ve-region.json` (the same 335-point
table O3 uses for naming), within `place_naming.nearest_fallback_km` (100 km),
and publishes **only**:

- `state_name_es` / `state_code` (as the O1 record carries them),
- `municipio` name,
- the **municipio centroid** (public geography, not a person),
- `nearest_km` — how far the report was from that centroid, rounded to km.

They appear in no log, no store, and no stream frame. The stream's `felt`
event carries the coarsened place and nothing finer.

**Why municipios and not jittering:** jitter is a lie with a distribution — a
published point claims to be where someone was, and de-jittering is arithmetic
anyone can do. A municipio centroid claims to be the centre of an
administrative area with thousands of inhabitants, which is true and legible.
Coarser by design, honest by construction.

A report **without** a location is accepted and counted in the totals; it
appears in no municipio aggregate and at no map point. Refusing it would teach
users to fake a location, which is worse data than an absent one.

Outside the region bbox the report is refused outright (`outside-region`,
422) — consistent with node frames' `site-out-of-region`. Inside the bbox but
beyond the 100 km fallback (open sea, far Trinidad), the report is accepted
with `municipio: null` and scoped by `scope_class` — the bbox deliberately
includes the Trinidad/Paria margin whose events are felt in Sucre
(`docs/scoping-normalisation.md`).

`client_id` is a random uuid: it correlates a browser's reports (auditability,
§4) and carries no identity beyond that. `comment` is treated as public from
the moment it is accepted.

---

## 4. Abuse stance — a public POST endpoint, stated plainly

**Anyone on the internet can POST /felt and claim to have felt anything.** The
mitigation list is short, and it is the node-transport list pointed at people
instead of phones:

1. **It cannot fabricate an alert.** Felt reports never enter the record
   store, never reach `mayTrigger`, and never change an O1 record. They ride
   the stream under their own named event; the alert path is untouched by
   construction, not by filtering.
2. **Rate and volume are capped per identity** (node-transport.md §6 idioms,
   the same `NodeRateLimiter`):

   | cap | value | why |
   |---|---|---|
   | max body | **4 KiB** | a report is < 1 KiB; the cap never truncates a legitimate one |
   | per `client_id` | **burst 4, sustained 1 / 300 s** | one person, one quake: a couple of reports, retries included |
   | per IP (`x-forwarded-for`) | **burst 20, sustained 1 / 30 s** | a NAT'd household shares an address; 20 covers it |
   | dedupe | by `nonce`, last 10 000 | a retried POST answers `duplicate` and counts once |

   The IP key is `x-forwarded-for` when a proxy provides it, else the shared
   `"unknown"` bucket. Without a proxy there is no per-IP truth, and pretending
   otherwise would be a cap that only fires in the deployment that does not
   need it. Stated, not papered over.
3. **A retry never costs a token.** Dedupe runs before the limiter (a
   deliberate divergence from the node order, which limits first): a duplicate
   is answered from memory, so a flaky link retrying forever is safe, and the
   only thing the ordering exposes is which random nonces exist — worth
   nothing.
4. **Retention is the aggregation window's ceiling:** reports and their
   `received_at` are kept 24 h, then gone. The NET is not an archive (the same
   rule as node raw data).
5. **A manufactured cluster is legible.** Every report carries its random
   `client_id` and its municipio — never a precise place. What a cluster can
   and cannot skew is a §5 question.

**What is *not* mitigated, and will not be pretended otherwise:** a flood from
many distinct IPs exhausts no per-identity cap; a coordinated group can skew
one municipio's median for as long as the window decays. What we can do is
make it *visible*: per-municipio counts are published next to the median, the
client ids are on every report, and the decay (§5) means a spike must be
continually renewed to stay visible. Forgery legible, not impossible — the
node-transport §3 conclusion, unchanged.

---

## 5. Aggregation — per-municipio decayed weighted counts, deterministic

The question a map answers is "where was it felt, and how strongly, *now*?" —
so every report's weight decays with its age:

- **window:** reports with `now − felt_at_utc ≤ window_s` participate.
  Default 6 h; `GET /felt/aggregate?window_s=` clamps to `[300, 86400]`.
- **weight:** `w = 2^(−age_s / 3600)` — half-life 1 h. An hour is how long an
  event is news on this client: `SHAKE_WINDOW_S` in `web/src/fronts.ts` keeps
  the felt-area overlay up for exactly as long. The NET and the client share
  the constant (`FELT_HALF_LIFE_S`), so neither can drift.
- **per municipio:** `count` (integer), `weight` (sum, rounded to 3 decimals
  **at output only** — never an intermediate), `latest_felt_at_utc`, and
  `median_band` — the weighted median: the smallest band whose cumulative
  weight from `not-felt` upward reaches half the total weight. A median, not a
  mean: one `severe` among dozens of `light` must not manufacture an extreme,
  and bands are ordinal — means of ordinals are a category error.
- **totals:** every in-window report, including location-less ones.
- **provenance:** the band is a human observation, stamped
  `{kind: "measured", source_ref: "felt:<client_id>"}` on each report; the
  aggregate is VREM's own computation, stamped
  `{kind: "model", model_ref: "felt-decayed-median@1", calibrated: false}` —
  aggregates are built from measured values only, and the computed summary
  says what it is (`docs/data-model.md`).

**Determinism is a requirement, not a vibe.** The same reports and the same
`now` must produce byte-identical output, or a test cannot pin the method and
an auditor cannot reproduce a number:

- `now` is a **parameter** of the pure function — no wall-clock read inside it.
- inputs are sorted by `nonce` before any summation, so floating-point
  addition runs in one fixed order (IEEE-754 addition is deterministic for a
  fixed order; the order is the part that must be pinned);
- ties in every ordering break by key, never by insertion order;
- rounding happens once, at output.

The function lives in `net/src/felt-aggregate.ts` and is **imported, not
re-implemented**, by the web client — the map overlay and the API answer from
one implementation, the same discipline as the wavefronts routing the panel's
own `predictAt`.

---

## 6. Wire

### `POST /felt`

Request body: the §1 document. Success:

```json
{ "status": 200, "duplicate": false,
  "report": { "...the accepted view, § below..." },
  "received_at_utc": "2026-10-13T19:00:00.000Z" }
```

A duplicate nonce answers `200 {"status":200,"duplicate":true}` — a success
the client moves past, not retries. Every refusal carries a machine-readable
`reason` (a node-transport §8 rule: a client can act on a reason, never on
"400 Bad Request"):

| reason | status | meaning |
|---|---|---|
| `report-too-large` | 413 | body over 4 KiB |
| `malformed-report` | 400 | body is not JSON |
| `invalid-report` | 400 | schema violation; `detail` names the field |
| `felt-at-in-future` | 400 | `felt_at_utc` more than 5 min ahead — malformed, not clamped |
| `outside-region` | 422 | location outside the region bbox (§3) |
| `felt-too-old` | 422 | older than the 24 h retention window |
| `rate-limited` | 429 | `retry-after` header carries the wait |

### The accepted view

What the NET retains, broadcasts, and returns — and the **only** place a
report's location appears:

```json
{
  "schema_version": 1,
  "nonce": "…", "client_id": "…",
  "intensity": "light",
  "place": { "scope_class": "venezuela-mainland", "state_code": "VE-A",
             "state_name_es": "Distrito Capital", "municipio": "Caracas",
             "latitude": 10.4806, "longitude": -66.9036, "nearest_km": 4 },
  "felt_at_utc": "…", "received_at_utc": "…",
  "event_record_id": null, "comment": null,
  "provenance": { "kind": "measured", "source_ref": "felt:<client_id>" }
}
```

`place` is `null` when the reporter sent no location; `municipio` is `null`
when no centroid was within the fallback (§3).

### `GET /felt/aggregate?window_s=`

The §5 aggregate for the requested window. Deterministic given the reports and
the instant of the call.

### `/stream` — the named `felt` event

Each accepted report is broadcast as `event: felt`, `data` = the accepted view.
SSE named events dispatch only to listeners registered for that name, so every
existing client — which listens for `record|alert|health` — **ignores** a
`felt` frame rather than misreading it. That backward compatibility is why the
felt traffic is not smuggled through the `record` envelope.

No snapshot on connect, on purpose: the client fetches
`GET /felt/aggregate` when it attaches and re-fetches on a timer, so a frame
missed during the attach race self-heals instead of needing replay state in
the stream.

### Same-origin, like everything else

VREM-NET sets no CORS headers anywhere, and /felt is no exception: clients
speak same-origin `/felt`, exactly as they speak same-origin `/stream`
(`web/serve.ts` exists to keep it that way in development). Deployment note,
stated as a gap because it is one: the dev proxy forwards four paths today
(`/stream`, `/alerts`, `/health`, `/records`); `/felt` and `/felt/aggregate`
need the same one line added there. Until then the web control degrades to an
honest error in development; production reverse proxies need no change beyond
forwarding the two paths.

---

## 7. What this lane does **not** do

- No authentication, no accounts: identity is a random uuid plus IP hygiene.
- No comment display: comments are retained and count toward nothing in this
  wave; showing other people's text to the public is a moderation surface, and
  opening one without an operator behind it is how a safety tool gets vandalised.
- No historical archive: 24 h of reports, then gone (§4).
- No fitting of `physics/mmi.ts`'s band table from the reports — that needs a
  calibrated instrument alongside each report and is future work; the table
  stays the approximation its header declares it to be.

## 8. See also

- `docs/node-transport.md` — the idioms inherited: NET-clock arrival,
  token-bucket limits, machine-readable refusals, honest limits.
- `docs/data-model.md` — provenance discipline; why the report is not an O1 record.
- `docs/scoping-normalisation.md` — the bbox, the municipio table, the Trinidad margin.
- `schemas/felt-report.schema.json` — the normative record shape.
