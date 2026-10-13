# Authoritative feed reconnaissance

**Status: awaiting FUNVISIS reply — one of three addresses bounced; the
institutional inbox stands** — last updated 2026-10-13.

This file is the record of how we get an authoritative Venezuelan feed, and what
the public data actually looks like. It exists so nobody has to re-probe the
FDSN catalogue to rediscover the same gap.

---

## The outreach

| | |
|---|---|
| **Sent** | 11 Oct 2026, 14:35 (GMT-4) |
| **From** | Kenny Zhang `<zhangk@ciccaracas.com.ve>` — educational address, Colegio Internacional de Caracas |
| **To** | FUNVISIS — `info`, `faudemard`, `mpaolini` |
| **Subject** | *Consulta sobre disponibilidad de datos sísmicos en tiempo real de la Red Sismológica Satelital Nacional (VE / FUNVISIS)* |
| **Framing** | Personal, non-commercial, educational. Offered to test any service recommended, document the procedure, and contribute back. |
| **Delivery (13 Oct)** | `mpaolini@` **bounced** — `550 5.1.1 Recipient address rejected`, from their own Proxmox gateway (`pmg.funvisis.local`) relaying to an internal host. `info@` and `faudemard@` produced **no bounce**: their gateway accepted those recipients. |
| **Reply** | **none yet** |

### What the bounce tells us (and what it does not)

- Their mail infrastructure is **alive and answering** — a mailbox was rejected
  by name at RCPT time, which means our mail reached *their* gateway and was
  judged there. This is not a blocked domain or a dead institution; it is one
  stale mailbox.
- `info@funvisis.gob.ve` is the address FUNVISIS **publishes** as its
  institutional contact (their website lists it alongside `gh@` and
  `museovisitas@`), which is presumably why it was accepted. The outreach
  therefore stands, via the published inbox.
- **Implication for the next attempt:** one polite follow-up to `info@` only,
  after a reasonable interval (~5 business days), forwarding the original —
  no re-send to `mpaolini@`. Phone/fax and `@SomosFunvisis` exist if a human
  channel is ever needed. **D2 still governs: cooperate, never block.**

The framing matters: it is explicitly *companion, not competitor*, and it asks
for guidance rather than demanding access. That is the posture the whole project
takes with the official system.

### Questions asked

1. Is there a SeedLink server, or any other real-time data service, we can
   consume?
2. What happened to transmission to the international FDSN nodes between 2022
   and 2024 — is that interruption ongoing?
3. Is there any access path for academic or non-commercial projects, even with
   registration?
4. Are there regional seismic data nodes in the area that could serve as an
   additional source?

---

## What the FDSN catalogue actually shows (our own probing)

- Network **VE** is registered as **active**: ~40 stations, no end-of-operations
  date.
- **VE.FUNV** — no data before 2022; intermittent 2022–2024; the last locatable
  period is **July 2024**.
- Of **27 VE stations** queried, **none currently transmit**. Six transmitted in
  2022–2023, three in 2024.
- **IU.SDV** (Santo Domingo, Mérida) — GSN global network, continuous archive to
  **mid-2026**, but **no data in the last 48 h**.
- Of the **90 stations nearest Caracas**, the only one with recent data is
  **CU.GRGR (Granada)** — roughly **600 km away**.

### Reading of it

The VE network is *registered* as live but is, in practice, **not publishing
waveforms to public FDSN services**. The gap is not on our side: it is a
publication/transmission gap that opened around 2022 and has not closed.

---

## On-the-ground reality (the Phase 1 constraint)

- We have roughly **5–6 stations** across the whole country.
- **One of them has unstable power** and drops offline for **more than 2 days**
  at a time.

---

## Implications for the architecture

1. **Local detection cannot be the anchor yet.** Five or six stations cannot
   deliver national EEW. The nearest working station to Caracas being ~600 km
   away means a Caracas event gives essentially *no* warning time — a **physical**
   limit, not a software one. We document it as such rather than paper over it.

2. **Multi-source with health tracking is mandatory from day one.** With a
   station routinely offline for over two days, any logic that assumes a source
   is present is broken by design. The feed layer must track per-source
   staleness and degrade gracefully.

3. **Global networks carry the anchor role for now** — USGS / EMSC (FDSN and
   GeoJSON) for authoritative events, plus IU.SDV for regional waveform while it
   is up.

4. **FUNVISIS stays the intended domestic authority.** We do not block on the
   reply. If they open a SeedLink or an academic path, it slots in as another
   source behind the same interface.

5. **This validates the community flywheel as the critical path**, not a later
   enhancement. With the state network effectively dark, the mesh is the only
   route to real detection capability.

---

## Question 4 — regional nodes (answered)

We do not have to look for a regional node; we went and probed for one
ourselves. The full, verified inventory lives in
[`sensor-inventory.md`](./sensor-inventory.md). The headline:

- **AM.R1818** — a Raspberry Shake 4D in **greater Caracas, ~8.3 km from the
  centre**. Live, 100 Hz, vertical geophone **plus** 3-component accelerometer.
  Hosted by a third party, but **publicly readable** via FDSN — ownership does
  not gate access. Measured latency **~55–60 min**.
- **AM.R3E31** — Trinidad, ~550 km. Live, too far to help the mainland.
- **~14 further citizen stations** registered around **Mérida and the Andes**,
  all currently returning zero bytes. A **dormant mesh** — hardware and willing
  people already exist; only the publishing is missing.

The verdict that matters: the Caracas station is a **~75× improvement in
distance** over the previous best (600 km to CU.GRGR), and it is the right
instrument. But its ~1 h public latency makes it a tool for **verification and
calibration, not for alerting**. The constraint is the delivery path, not the
sensor.

**That latency is now confirmed to be real, not a probing artefact.** The
hypothesis of `legacy-inventory.md` §2.1 — that a tail-polling aggregator would get
seconds where a fixed-window archive query gets an hour — was tested and
rejected on 2026-10-13 (`tool/probe-r1818-latency.py`, results in
`../probes/`): rolling windows ≤15 min old return zero bytes, cycle after
cycle, while ~50–55-min-old data is present. The wall is in the publication
path. Full record: [`sensor-inventory.md`](./sensor-inventory.md).

---

## Next

- **Do not block on FUNVISIS.** Cooperate if they engage; do not depend on it.
- Build the feed adapter against USGS / EMSC so Phase 1 proceeds regardless.
- Pursue the two shorter paths: **wake the dormant Mérida cluster**, and ask the
  **R1818 host** for a direct low-latency stream — *now evidence-backed: the
  public archive is provably ~1 h behind (probe, 2026-10-13), so the host's own
  delivery path is the only route to a fast R1818.*
- Promote the **phone accelerometer** to a first-class sensor — it is our only
  real-time-capable instrument today. *The Step 0 probe that could have
  overturned this premise confirmed it instead.*
