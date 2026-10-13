# Source health & resilience — decision O2

**Decision (recorded in `phase1-decisions.md`):** VREM-NET tracks a health
state **per source**, driven by the per-source freshness thresholds in its
descriptor (`schemas/source-descriptor.schema.json`), with the state machine
and the degraded-mode rules below. The set of sources lives in
[`config/sources.json`](../config/sources.json), validated by
[`schemas/source-registry.schema.json`](../schemas/source-registry.schema.json)
— **adding a source is editing data, not code.**

Two proven references are merged here, on purpose:

- **DPIP's `RealtimeChannel`** staleness model (`connecting` / `live` /
  `stale` / `offline`) — the Taiwan stack's client-side answer, adapted
  server-side inside VREM-NET (decision D1).
- **The legacy `server.cjs` health/latency/dedup patterns**
  (`legacy-fit.md` §1) — `computeHealth`, latency decomposition, cross-author
  dedup, and the restart freshness guard. Take the patterns; the file itself
  is not ported.

---

## The state machine (per source)

```
            first successful poll
 connecting ────────────────────────▶ live
     ▲   newest datum age ≤ stale_after_s
     │
 live ── newest datum older than stale_after_s ──▶ stale
     ▲                                               │
     │  fresh datum arrives                          │ newest datum older than
     │                                               │ offline_after_s, or failures
 offline ◀───────────────────────────────────────────┘ lasting > offline_after_s
```

- **`live`** — the newest available datum is younger than the source's own
  `stale_after_s`. Only `live` sources may ground an alert.
- **`stale`** — the source still answers, but its newest datum is older than
  `stale_after_s`. Keep polling; keep displaying; **never present as current.**
- **`offline`** — the newest datum is older than `offline_after_s`, or the
  poller has been failing longer than that. Stop counting on it entirely.
- **`connecting`** — before the first successful cycle. Exists only inside the
  NET; a datum can never carry it (the alert record's `sources[].freshness`
  enum is `live`/`stale`/`offline`).

### The fine print that makes it work (legacy lessons)

1. **A clean close is not a failure.** An idle-but-working endpoint must not be
   demoted just because it has nothing to say (`failover.py`'s rule).
2. **Stall detection:** a TCP connection that opens and then sends nothing is
   indistinguishable from healthy unless bytes are required. Health is judged
   on data received, never on connections made.
3. **Latency is decomposed, not averaged** (`computeLatency`): transit
   (source→NET), hold (NET processing), and sample age (source's own lag) are
   reported separately. "The source is slow" and "we are slow" are different
   problems.
4. **Calibrated time, or staleness is theatre.** SNTP primary with an HTTPS
   `Date`-header fallback (D1). Staleness math on a drifting clock is a guess
   wearing a uniform.

---

## Degraded-mode rules

1. **A stale source is never presented as current.** Every SSE frame carries
   the per-source state next to the data. The client decides how to *show* it;
   the data never lies about itself.
2. **Alert eligibility.** A record may ground an alert only when at least one
   source with `role: anchor` or `role: confirm` is `live`. `verify` sources
   (AM.R1818's ~1 h, IU.SDV's quietude) **never** trigger alerts, whatever
   their state. This rule is why `role` exists in the registry.
3. **Degraded mode.** When no anchor or confirm source is `live`, VREM-NET
   announces degraded mode — in `es-VE`: *fuentes oficiales con retraso* — and
   alerting **suspends rather than invents**. Silence with a stated reason is
   honest; a made-up number is not.
4. **Backoff with a cap** (`poll.backoff_max_s`): failures get exponential
   backoff, never a hammering loop. Where an upstream offers validators
   (ETag / `If-None-Match`), revalidate — a 304 costs them nothing (the
   companion posture, D1).
5. **Cross-author dedup** (legacy `server.cjs` rule, thresholds as data in
   `data/region/venezuela.json`): reports from different sources are merged
   into one record when origin times, epicentres and magnitudes are within the
   correlation window — so the same quake does not alert twice. Merged records
   keep every source's own values (see `data-model.md`).
6. **Restart freshness guard:** after a NET restart, records older than the
   dedup window are not re-alerted. A reboot must never re-cry wolf.
7. **Every transition is logged with timestamps.** This is the raw material
   for Phase 4's audit trail — an outsider must be able to ask "when exactly
   did USGS go stale?" and get an answer from the record.

---

## The registry is data

`config/sources.json` holds one descriptor per upstream
(`schemas/source-registry.schema.json` validates the set). Consequences:

- Adding FUNVISIS the day they answer (D2) is a file edit, not a deploy.
- `enabled: false` is how a source waits — the FUNVISIS placeholder ships in
  the registry today, endpoints empty, exactly as D2 requires.
- The registry is hot-reloadable; health state survives a reload per
  `source_id`.

**Known edge, stated honestly:** IU.SDV has been quiet for days
(`sensor-inventory.md`). The health model will hold it `offline`, and that is
the model *working* — an offline source that says so is worth more than one
silently assumed present.
