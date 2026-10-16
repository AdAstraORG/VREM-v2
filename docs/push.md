# Phone push — the ntfy publish contract

**This is a contract, not documentation.** The Kotlin app (the DPIP-style
subscriber, next wave) will be built against it, and `net/push/` implements
it. Where it leaves a hole, it says so in §10 rather than quietly widening.

**Why it exists at all.** ROADMAP Phase 3 exit: *"an alert reaches a phone
over two independent paths."* The P2P relay (agent/relay) is one; this is the
other. A push path has a property no in-app stream has: **it works when the
app is closed, the screen is locked, and the phone is on carrier NAT** — which
is how a phone actually spends an ordinary day in Venezuela.

The shape follows the proven legacy adapter (`server/astra-api/ntfy.cjs`,
236 lines, decision-tested — `legacy-inventory.md` §4.5): one push per quake,
cancels only if we actually alerted, priorities on a 1–5 ladder. What is new
is where it lives: **inside VREM-NET**, so the phone never touches an upstream
and D1 stays true — one publisher, N subscribers.

---

## 1. Transport — ntfy, JSON publish, one POST per message

[ntfy](https://ntfy.sh) is a small open-source pub/sub push service. A phone
app subscribes to a *topic*; anything published to that topic arrives as a
notification. No account, no vendor lock-in, works with a self-hosted
instance or the public `ntfy.sh`. The Android ntfy app delivers at priority 4+
through Doze; on iOS, priority 5 + Critical Alerts can break through
Do-Not-Disturb — which is exactly what a strong-earthquake alert is for.

**Decision: the JSON publish form.** The publisher POSTs one JSON object to
the endpoint's root URL, with the topic inside the body:

```sh
curl -si http://ntfy.example.ve/ \
  -H 'content-type: application/json' \
  -d '{"topic":"vrem-ve-x-national","title":"…","priority":5,…}'
```

Chosen over the header form (`X-Title`, `X-Priority`, …) for one reason that
has already bitten this project once: **HTTP header values are ByteStrings.**
`fetch` rejects headers containing code points > 255, which is why the legacy
adapter needed `asciiOnly()` to strip the very accents an es-VE title is made
of. With the JSON body, title and message travel as UTF-8 and the accent
survives — no stripping, no second code path. A real-world detail most ntfy
integrations get wrong; we already paid for the answer once.

**One message = one POST.** No persistent connection, no bespoke protocol:
every network in Venezuela already carries HTTPS POST, and a publish that
times out is retried by *not* retrying — the publishing policy (§6) is
idempotent per record, so a lost POST degrades to a missed push for one
record, never to a duplicate storm.

---

## 2. Topic design — per-state topics + one national topic

**Decision: the NET publishes each alert to at most two topics** — a national
topic (every published alert) and the affected state's topic:

```
{prefix}-national            e.g. vrem-ve-x-national
{prefix}-state-{code}        e.g. vrem-ve-x-state-r   (VE-R, Sucre)
```

`{prefix}` is per-deployment (§8); `{code}` is the record's
`place.state_code` lowercased with the `VE-` dropped, matching the O3
geography classifier the NET already ran. Topic names are restricted to
`[-_A-Za-z0-9]{1,64}`; the publisher sanitises the prefix (invalid characters
become `-`, the final name is truncated to 64) so a config typo degrades to an
ugly topic name instead of a 400.

### Why per-region topics win

ntfy does **no server-side filtering**: a subscription receives everything on
its topic. That makes the alternatives concrete:

| Option | Verdict |
|---|---|
| **Per-state + national topics** | **Chosen.** |
| One topic, client-side filter | Loses. |
| One topic per event | Loses, decisively. |

- **One topic + client filter loses** because the filter must then live in
  *every* client: each phone wakes for every alert in the country — battery,
  Doze exemptions and lock-screen noise included — and the relevance policy is
  re-implemented N times. That is exactly the duplication D1 exists to
  prevent, moved to the worst possible place. A phone that subscribes to its
  state + national needs **zero** client-side filter logic.
- **Per-event topics lose** because a subscriber cannot pre-subscribe: the
  app would need a discovery round-trip in the minutes when it least has
  them, and the topic set becomes unbounded (rate limits and abuse surface
  with it).
- **Per-state topics win** because publishing is per-topic, not
  per-subscriber: the cost is bounded by 24 states + 1 national, and the NET
  — the one writer — already knows the scope. Blast radius shrinks too: the
  per-topic minimum interval (§6) means a burst of small events in one state
  can never silence another state's alert.

An event with no `state_code` (a community detection carries no place yet,
and a neighbour event is foreign soil) publishes to the **national topic
only** — per-state fan-out of unplaced events needs a predicted-intensity
model the NET does not publish yet (§10), and inventing one here would be
exactly the dishonesty the health model forbids.

### The security model, stated plainly

On ntfy, **the topic name is the credential** — anyone who knows it can
subscribe *and publish*. Therefore:

1. `{prefix}` carries a per-deployment secret segment, set in
   `config/push.json`, distributed out-of-band with the app, and never
   published. `vrem-ve-dev` is this checkout's honest placeholder.
2. Topics are capabilities, not identifiers: there is no per-user topic, no
   device id, no phone number in the wire (§3) — a subscriber learns nothing
   about any other subscriber.
3. An endpoint may require auth (`token` on the endpoint descriptor →
   `Authorization: Bearer …`); a self-hosted instance fronting a public topic
   should run ntfy's own access control.
4. Only the NET publishes (D1). A forged record still cannot reach a phone:
   it must first pass `mayTrigger` (anchor/confirm at `live`), and the push
   re-checks the magnitude floor (§6).

---

## 3. Payload contract

The POST body is a JSON object with exactly these fields:

| Field | Type | Required | Contract |
|---|---|---|---|
| `topic` | string | yes | One of the §2 topics. One POST per topic — no array publishes. |
| `title` | string | yes | `Sismo M{m}` / `ALERTA SÍSMICA M{m}` (priority 5) / `Cancelado M{m}`. Kept short: it is the bold line on the lock screen. |
| `message` | string | yes | Multi-line, UTF-8, es-VE. **The first line is the lock-screen headline** — see below. |
| `priority` | int 1–5 | yes | The §4 ladder. |
| `tags` | string[] | yes | Emoji shortcodes, from the pinned §5 vocabulary. The visual cue. |
| `click` | string | no | Deep link, present only when `publish.click_url` is set. |

No `actions`, no `markdown`, no attachments: the phone must be able to render
the alert from `title` + `message` alone with zero optional features. Extras
are reserved until the app wave asks for them.

### The first line, when the screen is locked

Android shows the notification's title plus the **first line** of `message`
on the lock screen; the rest needs an expand. The contract therefore is:

> **Line 1 must stand alone.** A person who reads only line 1 learns
> magnitude, place and depth — everything a first reaction needs.

```
M7.3 · frente a la costa de Sucre · prof. 147 km
M5.2 · Sucre · prof. 10 km
M6.1 · 34 km al NO de Cúcuta, Colombia
```

Grammar of line 1 (es-VE, from the record's own fields):

- `M{m}` — one decimal, point separator (matches the source record and every
  downstream grep; a stated decision, not an accident).
- place: `frente a la costa de {state_name_es}` for `venezuela-offshore`
  (the O3 classifier assigns the nearest state), `{state_name_es}` for
  `venezuela-mainland`, the source's raw place string for `neighbour`.
- `prof. {d} km` — depth rounded to whole km.

Magnitudes and depths use the point separator; hours are `HH:MM` **UTC,
labelled** (O3: the UTC-only rule — converting to Venezuela time is the
client's display job, never the wire's).

---

## 4. The priority ladder

ntfy priorities 1–5. 5 is the one that can break through DND (iOS Critical
Alerts; Android max-importance), so **5 must mean "wake everyone", and only
that**. The ladder is a pure function of the record and the thresholds —
no clock, no network, no I/O — so it is assertable (the same norm as the
alert engine: a safety threshold nobody can challenge is worthless).

| priority | when | ntfy meaning |
|---|---|---|
| **5 max** | Venezuela (mainland **or** offshore) with `M ≥ max_m` (default 6.0) | critical — breaks through DND |
| **4 high** | Venezuela with `M ≥ strong_m` (default 5.0); neighbour at/above its alert bar (`min_magnitude_alert_neighbour`, 6.0) | high — sound + heads-up |
| **3 default** | everything else that publishes (Venezuela `M ≥ min_magnitude_alert`, 4.0; unplaced records that pass the floor) | default notification |
| **2 low** | cancellation of a previously pushed alert | silent-ish; no siren |
| **1 min** | **reserved — never published.** A real EEW must never arrive as min priority; the absence is a decision, documented here | — |

Two escalations, each **+1, capped at 5**:

- `derived.node.classification === "fuerte"` — the node's own shake
  classifier called it strong.
- `derived.predicted_intensity_mmi ≥ 7` — **reserved input** (the NET does
  not publish derived intensity yet; when it does, the ladder picks it up
  with no contract change).

Two caps, stated so they cannot look like accidents:

- **An unplaced record never reaches 5.** Priority 5 is reserved for events
  scoped to Venezuela; a community detection carries no `place` yet, so the
  most it can earn is 4 (escalation included).
- **The alert floors are region policy, not push policy.**
  `min_magnitude_alert` / `min_magnitude_alert_neighbour` come from
  `data/region/venezuela.json` via the wiring — one source of truth.
  `strong_m` / `max_m` live in `config/push.json` because they are delivery
  presentation, not scoping.

---

## 5. es-VE message grammar

Full body, alert (priority 3 shown; 4–5 swap the advice line):

```
M5.2 · Sucre · prof. 10 km
Fuente: USGS · 16:50 UTC

Puede sentirse en tu zona. Mantén la calma; sigue la información oficial.
```

- **Line 1** — the §3 headline.
- **Line 2** — `Fuente: {label} · {HH:MM} UTC`, plus ` · magnitud sin
  calibrar` when `event.magnitude.uncalibrated` is true. The provenance
  discipline travels to the phone: a model magnitude is *announced* as one,
  never silently formatted like a source value.
- **Line 4** — advice, by priority:
  - 5: `Sacudida FUERTE posible en tu zona. Agáchate, cúbrete y sujétate; aléjate de ventanas y muebles altos.`
  - 4: `Sacudida moderada posible. Aléjate de ventanas y objetos que puedan caer.`
  - 3: `Puede sentirse en tu zona. Mantén la calma; sigue la información oficial.`

Cancellation body (priority 2, tags `["white_check_mark"]`):

```
M5.2 · Sucre · prof. 10 km
Cancelada por la fuente (USGS). No se espera sacudida de este evento.
```

Source labels (pinned map; unknown ids pass through verbatim — the wire never
invents a friendly name):

| source_id | label |
|---|---|
| `usgs` | USGS |
| `emsc` | EMSC |
| `funvisis` | FUNVISIS |
| `iu-sdv` | IU.SDV |
| `am-r1818` | AM.R1818 |
| `node:{id}` | sensor comunitario |

The label is taken from `sources[0]` (the grounding source). Corroborating
sources added later by a merge are visible in the app and on the web map;
the push names the source that grounded it.

Tags vocabulary (pinned; ntfy maps shortcodes to emoji):

| priority | tags |
|---|---|
| 5 | `["siren", "rotating_light"]` |
| 4 | `["rotating_light"]` |
| 3 | `["information_source"]` |
| 2 | `["white_check_mark"]` |

---

## 6. Publishing policy — one push per quake

The publisher sits **after** the NET's own gate: it is invoked only for
records that already passed `mayTrigger` (an anchor/confirm source at
`live` grounded them). It adds three rules of its own:

1. **The magnitude floor is re-checked here.** A community detection can
   carry `magnitude 0` (`no-evidence`) — the registry's `role` decides
   whether it *may* ground an alert; the floor (`min_magnitude_alert` /
   `min_magnitude_alert_neighbour` by scope, §4) decides whether it is worth
   a wake-up. Scope `outside` never publishes.
2. **One push per `record_id`** (the legacy rule that survived review): the
   first alert publishes; later revisions of the same quake ride `/stream`
   and the web map — a revision inside the correlation window is noise, and
   the phone already holds the honest number one tap away. `status:
   "cancelled"` publishes **one** cancellation — and only if we actually
   pushed before; there is no louder way to say nothing.
3. **Per-topic minimum interval** (`publish.min_interval_s`, default 60 s):
   a topic that just carried a message suppresses lower-or-equal-priority
   *alert* messages until the interval elapses. Two messages are **never
   suppressed**: a priority-5 alert (an M6 is never silenced by an M4.2 from
   thirty seconds ago) and a cancellation — retracting a false alarm is the
   rarest, most important correction a topic can carry, and it must always
   get through. Suppressions are counted per topic and visible in
   `/push/health`, never silent.

The ledger is bounded (`publish.max_ledger`, default 500, oldest evicted):
a NET that runs for months must not grow a push ledger without bound.

---

## 7. Delivery confirmation and publisher health

**Confirmation = the endpoint's JSON response.** A 2xx whose body parses as
`{"id": "…", "time": …, "expires": …, "topic": "…"}` means **accepted by the
ntfy server**, and the `id` is recorded. It is honest about what it proves:
server acceptance, not handset delivery — handset-side confirmation belongs
to the app wave. A 2xx without parseable JSON counts as accepted, no id.
Anything else (non-2xx, network error, timeout — each POST is bounded by the
endpoint's `timeout_s`) is a failure.

**Tiers.** Endpoints are tried in config order: `primary` first; on its
failure, `fallback` **if enabled** (it is disabled by default, §8). Delivery
by either counts. Each endpoint's health is tracked separately, so "the
self-hosted instance is down and the public fallback carried the load" is a
sentence `/push/health` can answer.

**Health uses the O2 vocabulary, with one stated divergence.** Per endpoint:
`connecting → live` on first success; `offline` after
`health.offline_after_failures` (default 3) consecutive failures; any success
returns to `live`. Every transition is logged with a timestamp (O2 rule 7 —
the Phase 4 audit trail starts here). The divergence: **there is no `stale`.**
Staleness is a property of *data*; a publisher holds none. And silence never
degrades a publisher — no alerts is normal operation, so the clean-idle rule
(health-model rule 1) is the whole story here, not the exception.

**Failure never crashes the NET.** `onAlert` is fire-and-forget: the alert
path never awaits a POST, every fetch is timeout-bounded, and every failure
is counted and logged. A dead ntfy degrades the *publisher's* health, not
the pollers, the store, or the SSE fan-out. The state machine lives by the
health model's first sentence: degraded, not dead.

`GET /push/health` returns the whole picture:

```json
{
  "publisher_id": "vrem-push",
  "enabled": true,
  "endpoints": [
    { "url": "http://127.0.0.1", "tier": "primary", "enabled": true,
      "state": "live", "consecutive_failures": 0, "delivered": 12,
      "failed": 1, "last_success_at_utc": "…", "last_delivery_id": "mQ…" }
  ],
  "topics": [
    { "topic": "vrem-ve-dev-national", "published": 9, "suppressed": 2,
      "last_published_at_utc": "…" }
  ],
  "ledger_size": 3
}
```

---

## 8. Configuration — `config/push.json`

Data, not code (O2): renaming a topic or moving the strong/max thresholds is
a file edit. The file is **re-checked on every alert** (mtime), not on a
timer — the same hot-reload discipline as `config/sources.json`, driven by
the events that need it. An absent or unreadable file means *publisher
disabled*, not a boot failure (health-model: degraded, not dead).

| Field | Default | Meaning |
|---|---|---|
| `publisher_id` | `vrem-push` | Identity in `/push/health`. |
| `enabled` | `true` | Master switch. |
| `endpoints[]` | self-hosted primary, public fallback | `{tier: "primary"\|"fallback", url, token, enabled, timeout_s, note}`. Trailing `/` is stripped. `token` → `Authorization: Bearer`. **The public fallback ships `enabled: false`** — see its own note for why. |
| `topics.prefix` | `vrem-ve-dev` | Per-deployment secret segment (§2). |
| `topics.national` / `topics.state_prefix` | `national` / `state` | Topic suffixes. |
| `publish.min_interval_s` | `60` | Per-topic minimum interval (§6). |
| `publish.strong_m` / `publish.max_m` | `5.0` / `6.0` | Ladder thresholds (§4). |
| `publish.click_url` | *(empty)* | The `click` deep link; empty omits the field. |
| `publish.max_ledger` | `500` | Bounded one-push ledger (§6). |
| `health.offline_after_failures` | `3` | Endpoint `offline` threshold (§7). |

The alert floors (`min_magnitude_alert`,
`min_magnitude_alert_neighbour`) deliberately do **not** appear here: they
are region policy and arrive from `data/region/venezuela.json` through the
wiring — one source of truth, no drift.

---

## 9. What a hostile world can do (and cannot)

- **Cannot fabricate a push.** Only the NET publishes; only `mayTrigger`
  records reach the publisher; the magnitude floor is re-checked (§6). The
  strongest forgery on the ingest side is a quarantined record — that is
  node-transport.md's problem and it already holds the line.
- **Cannot subscribe silently.** Topics are capabilities (§2); the prefix is
  the secret. A leaked prefix is rotated by editing one file — and that is
  the whole procedure, on purpose.
- **Can spam us with garbage alerts** only by first becoming an
  anchor/confirm `live` source, which is a registry edit by a human. Rate
  limits per node already exist at ingest; per-topic intervals (§6) bound
  what reaches a phone even from ourselves.
- **Can take the fallback path only by taking both endpoints down.** Then
  pushes fail, health reads `offline`, every failure is counted, and the NET
  keeps serving `/stream` — the alert exists even when the bridge is down.

---

## 10. Not here yet — stated, not hidden

- **The phone app** (Kotlin, DPIP-style) subscribes in a later wave. This
  contract is what it will be built against; until it exists, any ntfy app
  pointed at the topics is a working receiver.
- **Handset delivery confirmation.** §7 confirms server acceptance. The app
  wave owns the "did the phone show it" question.
- **`derived.predicted_intensity_mmi` is a reserved input** (§4): the NET
  does not derive intensity into records yet. When it does, no contract
  change is needed.
- **Neighbour events publish national-only** (§2): per-state fan-out of
  foreign events needs cross-border intensity estimates we do not make.
- **GlobalQuake stays a poll-source candidate** (legacy-plan LP4), not a
  push target — nothing derived from its binary enters this repo, and the
  ntfy topics are consumable by any subscriber (a bot, a laptop, a future
  GQ-side plugin) without our involvement.
- **Escalation pushes.** A merge that raises a quake's magnitude does not
  re-push (§6 rule 2). If field experience says a +1.0 revision deserves a
  wake-up, that is a deliberate contract change — argued here first, not
  smuggled into the renderer.
