"""
slagg — a SeedLink v3+v4 aggregator, running **behind VREM-NET**.

**Ported** from `D:\\dev\\gq-countdown-cn\\slagg\\` (`AGPL-3.0`, byte-identical
licence — see `INGREDIENTS.md` §1). Nine stdlib-only modules, complete from
scratch, with an independent verifier written straight from the FDSN
`protocol.rst` rather than from the server's own code.

---

## Where it sits, and why that is the whole design decision

    upstreams                VREM-NET (Bun/TS)                clients
    ─────────                ────────────────                ───────
    EarthScope   ─┐                                  ┌──▶ SSE ─▶ web/desktop
    GEOFON       ─┼──▶ slagg (this) ──▶ one ──────────┼──▶ chat bots
    ORFEUS ODC   ─┤      :18000          poller       └──▶ push ─▶ phones
    shake-ve     ─┘   (loopback only)   per upstream

**Clients never connect to slagg.** It runs *behind* VREM-NET as one waveform
upstream alongside USGS / EMSC / FUNVISIS, which is what preserves D1's "one
poller per upstream" — and it is the same relationship every other upstream
has. The consequence, which is enforced in code rather than in a comment:
**the default bind address is loopback, not `0.0.0.0`.**

This matters because slagg is *itself* a server that fans out to many
subscribers. Left on a public interface it is a second, competing backbone
serving an audience nobody chose. `legacy-fit.md` §2.3 is explicit that the
clean arrangement is slagg behind the NET, and this port is that arrangement.

## What it is for, honestly sized

slagg was built to solve a **latency** problem — the legacy claim was that
polling a rolling window would beat the archive's ~1 h replication lag.
Measurement has since shown that the latency problem does not solve itself
(`INGREDIENTS.md` §2.1, `legacy-fit.md` §5.4; the probe is
`tool/probe-r1818-latency.py` in this repo).

**So do not size this as a real-time backbone.** Its value now is:

- **waveform access** — the only thing in either estate that speaks it; and
- **station coverage for verification** — ~5,400 stations known, ~4,100 live,
  ~194 networks, including 10 Raspberry Shake VE stations.

That is a verification and reach tool, not a countdown feed. Run it restricted
(`--include-net`) and let VREM-NET own everything time-critical. If it ever
starts carrying alerts, something has gone wrong that this docstring should
have prevented.

## Modules

    catalog   the list of upstream sources to try
    discover  probes the catalog and records what each server really carries
    net       buffered socket handling
    packet    SeedLink 3 / SeedLink 4 codecs and miniSEED field readers
    hub       station registry, ring buffers, subscriber fan-out
    upstream  one live connection per source
    server    the SeedLink server VREM-NET connects to
    verify    an independent client-side verifier, written from the spec

## Data

`discover.py` writes `sources.json`, a sweep result. **It is not committed.**
It is a measurement of one machine at one moment, it is 200 KB, and every
hostname in it rots. Run the sweep; do not trust a stale copy:

    python -m slagg.discover

## What changed in the port

- **`--host` defaults to `127.0.0.1`** (was `0.0.0.0`). See above. This is the
  one behavioural change, and it is the whole point of the port.
- `sources.json` is no longer committed; regenerate it.
- Docstrings carry the VREM framing. The **algorithm is untouched** — every
  module body is the legacy code, and the constants (`FAILOVER_S`, `RING_SIZE`,
  `QUEUE_SIZE`, the frame sizes) are the measured ones.

**Stdlib only. Python 3.9+.** That is non-negotiable for a node-side component
(`docs/phase1-decisions.md` D4).
"""

__version__ = "1.0.0"
VREM_PORT = "1.0.0-vrem"
