# VREM — Venezuela Real-time Earthquake Monitoring

> **If the Venezuelan government can't do it, us students and the peoples will.**

VREM is a **community-operated earthquake early warning (EEW) system for
Venezuela**. It runs *in companion of* the official system, not against it: it
defers to the authorities for the official numbers and adds what a stretched
state cannot — a dense citizen sensor network, redundant alert relays, and
delivery that reaches real people on the phones they already carry.

The network grows more trustworthy and more accurate with **every user it
adds**. Each new participant contributes a sensor node, a push relay, or a felt
report, and each of those shrinks a blind zone.

---

## Why this exists

Early warning lives or dies on two kinds of blind zone:

- **Detection** — there is no station near the epicenter, so nothing is seen
  in time.
- **Delivery** — the alert exists, but it never reaches the person who needed
  it.

A government network can only afford so many stations. A community network
scales with its membership. VREM's whole design is about turning users into
infrastructure.

---

## Where VREM sits

VREM is a derivative of the open-source [TREM](https://github.com/ExpTechTW)
stack (ExpTech Studio, AGPL-3.0). The upstream forks we build on are kept as
**reference material** in `../repos/` — read-only, synced to latest, never
edited in place. VREM is our own code, and it lives here, beside them.

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the layer model and how each
upstream project maps onto it, and [`ROADMAP.md`](./ROADMAP.md) for the build
order.

---

## Status

**Phase 0 — foundations.** The repository, the commit-as-changelog gate, and
the release discipline are in place. No runtime code yet.

---

## Working on VREM

Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) first. The short version:

```sh
git config core.hooksPath .githooks    # enable the commit gate
```

Every user-facing commit carries a bilingual changelog entry — **`es-VE`**
(Spanish, Venezuela) and **`en-US`** — because the commit message *is* the
release note. The format is in [`commit.md`](./commit.md).

---

## License

AGPL-3.0. VREM is a derivative work of AGPL-3.0 software, and it stays
AGPL-3.0. See [`LICENSE`](./LICENSE).

*Ad Astra* — to the stars.
