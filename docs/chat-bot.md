# Self-hosted chat bot — the MPR family, VREM edition

**This is a contract, not documentation.** A community operator runs this bot
against their own VREM-NET and their own Discord server. It settles what gets
posted, in which words, under which gates, and what happens when the upstream
disappears. Where it leaves a hole, it says so in §11 rather than quietly
widening.

**Why a bot at all.** ROADMAP Phase 3's third pillar: TREM's blueprint puts a
self-hosted chat bot in every community server (the `MPR` family —
`repos/MPR` is read-only reference). VREM-NET already fans out normalised
records over SSE; the bot is a **/stream CLIENT** — it never touches an
upstream, never becomes a second poller, and honours decision D1 by
construction. One process per host; one config block per community; N
communities can share one process because each block carries its own webhook,
location, thresholds and quiet hours.

**Family shape.** MPR plugins are plain JavaScript read by a plugin loader;
the EEW/PGA plugins post earthquake text into Discord. VREM's bot keeps that
spirit — a boring long-lived process that turns records into messages — while
staying zero-dependency: Bun or Node stdlib only, no `npm install`, no
`discord.js` on the standalone path (a plain webhook POST is plain HTTP).

---

## 1. What runs

`bots/vrem-bot` — one long-lived process:

- consumes `GET net_url` (SSE, plain `fetch` stream) — the `/stream` endpoint;
- dedupes by record id (§5);
- applies the per-community gates (§6);
- formats `es-VE` first with `en-US` parity (§3);
- delivers through a narrow `Sender` interface (§8); the shipped sender is a
  Discord webhook (plain HTTP POST);
- backs off honestly on upstream loss and posts one status line on reconnect
  (§7).

Runtime: Bun (decision D4). The only imports outside `bots/` are the shared
physics modules (`physics/countdown.ts`, `physics/mmi.ts`) and the NET's own
`net/src/types.ts` — the house drift-protection pattern: import the reference,
never re-declare it. Zero npm dependencies either way.

## 2. The stream it consumes

The NET's `/stream` emits `event:` + `data:` pairs, one JSON
[`StreamEvent`](../net/src/types.ts) per frame:

- `record` — every store insert/update/merge; `meta.snapshot: true` marks the
  connect-time history dump (last 50 records);
- `alert` — records that passed the NET's own trigger policy (anchor/confirm
  source `live`), including revisions of already-alerted records;
- `health` — per-source state, every ~30 s even when nothing happens. This is
  the bot's liveness signal: **health is judged on data received, never on
  connections made** (health-model.md fine print 2).

The bot posts **only from `alert` frames and from `record` frames that change
the status of an already-posted record** (revisions, cancellations — a source
can flip to `stale` between the record and the re-alert, and a cancellation
must survive that). `snapshot` frames seed the dedupe set and never post: a
restart must not re-cry wolf (health-model.md rule 6, client side). Frames
whose record `kind` is not `authoritative-event` (`community-detection`,
`felt-report`) are logged and ignored in this version — see §11.

## 3. The messages

Five kinds. Every kind exists in `es-VE` (default, the app's own language)
and `en-US` parity. Facts come from the record; everything VREM computes is
marked *prevista* (predicted); nothing is invented.

| kind | when | example (es-VE) |
|---|---|---|
| `alert` | first post of a record | below |
| `revision` | status or numbers change on a posted record | `✔ Actualización — M 5.2 → 5.4 (confirmado)…` |
| `cancellation` | source cancels a posted record | `⚠ Cancelado — la fuente retiró el sismo M 5.2…` |
| `status` | one line on reconnect after a real outage | `🔌 Reconectado a VREM-NET tras 4 min sin datos…` |

The `alert` template, line by line:

```
🚨 Sismo M 5.2 — 26 km WSW of Carúpano, Venezuela (Sucre)
📍 prof. 20 km · 18.3 km de Bermúdez
🕒 15:34 hora local · provisional · hace 12 s
〰️ Intensidad prevista en Bermúdez: MMI V — Perceptible por casi todos; algunos se asustan
⏱️ Onda S en ~8 s — agáchate, cúbrete, agárrate
🏛️ Fuentes: USGS · VREM en compañía del sistema oficial (FUNVISIS)
```

- **Headline** — magnitude (one decimal, as published, never averaged — the
  store's rule echoed) + the source's own place string verbatim (it is quoted
  source data and stays in the source's language) + the classifier's
  `state_name_es` in parentheses when present.
- **Line 2** — depth in km; when `depth_constrained` is set (the USGS 10 km
  convention), the message says `prof. 10 km (fija)` / `10 km (fixed)`. Then
  the epicentral distance to the community's configured location.
- **Line 3** — origin time in the community's local clock (§6 quiet hours use
  the same fixed offset), the record `status` (`provisional`/`confirmado`),
  and age.
- **Line 4** — predicted intensity band at the community's location, per §4.
  The descriptor text is `MMI_DESCRIPTION_ES` from `physics/mmi.ts` — the
  scale lives there and nowhere else. The English message carries a
  translation table kept in the bot; the roman numeral always comes from
  `mmiRoman()`.
- **Line 5** — seconds-to-S-wave, only when the protective instruction is the
  responsible thing to say: tier `alert` per `physics/mmi.ts` (`alertTier`,
  MMI ≥ V). If the S-wave has already arrived when the record is processed
  (the honest case for a minutes-lagging authoritative feed), the line says so
  instead of showing a fake number: `La onda S ya pasó en tu zona` /
  `The S-wave has already passed your area`.
- **Line 6** — attribution: the record's source ids, then the companion
  sentence. VREM works **en compañía del sistema oficial** — the message says
  so, every time: es-VE `VREM en compañía del sistema oficial (FUNVISIS)`,
  en-US `VREM operates in company of the official system (FUNVISIS)`.

Revisions state the old → new magnitude and the new status; cancellations say
plainly that there is no alert. Both bypass quiet hours and the minimum
interval: correcting the public record is never throttled (§6).

## 4. Where the prediction and the countdown come from

Preferred: **the record's published prediction.** When the record carries
`derived.ground_motion.nearest_places[]` (the scenario/replay path) and one of
its entries matches the community's configured `state` + `municipio`
(diacritic-insensitive), the bot uses that entry's `predicted_mmi` and
`s_arrival_s − elapsed`.

Otherwise: **computed locally with the same physics** —
`computeCountdown()` for the S-wave seconds and `intensityFloatToMmi()` for
the band, fed by the record's hypocentre, depth and magnitude. Same modules,
same corpus pins as the NET's scenario runner and the PC client, so three
surfaces cannot drift. Every value the bot shows this way is a model output;
the word *prevista* in the message is the provenance stamp a person can read.

If the physics modules cannot produce a finite answer (bad record), the bot
drops the intensity and countdown lines and posts the rest — a message with
fewer numbers beats a message with invented ones.

## 5. Dedupe

Key: `(record_id, status)`. First sight of a pair may post; a redelivered pair
never does. Capacity: bounded LRU of 1024 pairs; the oldest entry falls off
(silent for a week? a genuinely new status re-announces — correct). `snapshot`
frames seed the set without posting. A record frame for an *unknown* id is not
seeded — the `alert` frame for the same id must still be able to post.

No persistence across restart: on reconnect the NET's snapshot seeds the set,
so a restart cannot re-cry wolf. Events that happened while the bot was down
are honestly missed (§7 says so in the status line).

## 6. Per-community gates

Each community block carries its own gates; nothing is global except the
stream URL and backoff shape.

- **Thresholds.** `min_magnitude_post` (default 4.0) on the record's
  published magnitude; optional `min_predicted_mmi_post` (0 = off) on the
  band from §4. Below either: logged, skipped, **not marked seen** — a later,
  stronger revision arrives as a fresh pair and still posts.
- **Minimum interval.** `min_interval_s` (default 60) between two `alert`
  posts of the same community. Distinct events only: revisions,
  cancellations and status lines bypass it.
- **Quiet hours.** `start`/`end` in the community's local clock
  (`HH:MM`), fixed `utc_offset_min` — Venezuela is UTC−4 year-round (no DST
  since 2016); a fixed offset is a decision, not a shortcut. A window that
  crosses midnight (22:00–06:00) wraps; `start == end` means never quiet.
  During quiet hours, `alert` posts are suppressed **unless** the magnitude
  is at least `quiet_override_magnitude` (default 5.5) — quiet hours must
  never silence a genuinely strong event — and `status` lines are suppressed.
  `revision` and `cancellation` are **never** suppressed: at 3 a.m. the
  truthful correction is exactly what people need.
- Suppressed alerts are logged with the reason and the count. **They are not
  queued.** An EEW delivered an hour late is a lie about the present; silence
  with a stated reason is the health model's discipline.

## 7. Upstream loss — back off honestly

- **Stall detection.** No bytes for `stream.stall_timeout_s` (default 90 s —
  three missed health ticks) means lost, even if the TCP connection still
  stands. A clean connection that says nothing is not healthy.
- **Backoff.** On any loss (error, close, stall): delay
  `min(base · 2^(n−1), cap)` with n = consecutive failures, `base` 2 s,
  `cap` `stream.backoff_max_s` (default 300 s), plus 0–1 s jitter so N
  community bots do not reconnect in a herd. First frame received resets n.
  A clean close counts as a loss only if no frame arrived in the current
  connection.
- **Reconnect status line.** After a real outage (≥ 1 failed attempt), the
  first successful reconnect posts one line per community:
  `🔌 Reconectado a VREM-NET tras 4 min sin datos. Durante la interrupción
  pudo haber eventos sin anunciar.` — stated reason, no invented numbers,
  the honest admission that the outage had blind sides. Suppressed by quiet
  hours like any status line; never repeated per retry.
- Every transition is logged with an ISO timestamp — the Phase 4 audit trail
  starts in the operator's console.

## 8. The MPR seam

The engine never learns that Discord exists. Delivery is one narrow
interface:

```ts
export interface OutgoingMessage {
  kind: "alert" | "revision" | "cancellation" | "status";
  community_id: string;
  text: string;
}
export interface Sender {
  send(message: OutgoingMessage): Promise<void>;
}
```

`bots/src/sender-discord.ts` is one `Sender` (webhook POST, §9's retry
discipline). An MPR plugin wrapper is another: implement `Sender` over the
plugin loader's Discord client and feed the same engine — a thin adapter, no
fork of the formatting or gating logic. Tests inject a recording `Sender`;
no test touches a network.

## 9. The Discord webhook sender

Plain `POST webhook_url` with JSON `{username?, content, allowed_mentions:
{parse: []}}` — no mentions, ever; a bot that pings roles at 3 a.m. is its
own incident.

- 2xx → delivered.
- 429 → wait `max(retry_after body, header)`, retry (Discord's number wins;
  capped at 60 s).
- other 4xx → the webhook is misconfigured and will not heal: drop with a
  logged reason.
- 5xx / network error → exponential backoff 1 s · 2^n, cap 30 s, retried
  until `send_deadline_s` (default 120 s), then **dropped with a logged
  reason**. A message that missed its window is worth more as an honest drop
  than as a late lie.

## 10. Configuration

`bots/config.json` (copy `bots/config.example.json`; never committed). One
block per community:

```json
{
  "net_url": "http://127.0.0.1:8787/stream",
  "stream": { "stall_timeout_s": 90, "backoff_base_s": 2, "backoff_max_s": 300 },
  "communities": [
    {
      "id": "carupano",
      "name": "Carúpano",
      "enabled": true,
      "locale": "es-VE",
      "webhook_url": "https://discord.com/api/webhooks/ID/TOKEN",
      "username": "VREM",
      "location": { "latitude": 10.6722, "longitude": -63.2517,
                    "state": "Sucre", "municipio": "Bermúdez" },
      "thresholds": { "min_magnitude_post": 4.0, "min_predicted_mmi_post": 0,
                      "min_interval_s": 60 },
      "quiet_hours": { "enabled": true, "start": "22:00", "end": "06:00",
                       "utc_offset_min": -240, "quiet_override_magnitude": 5.5 }
    }
  ]
}
```

Run: `bun bots/vrem-bot --config bots/config.json`. Missing or invalid config
refuses to start with the reason on stderr — a bot that guesses is worse than
a bot that refuses.

## 11. Honest holes (this version, stated)

- **`community-detection` and `felt-report` records are ignored.** The record
  kinds exist so this version did not have to reshape anything; posting
  community detections (classification leve/moderado/fuerte) is the next
  contract revision, not a silent widening of this one.
- **No queue persistence.** An event that fires while the process is down is
  missed; the reconnect status line says so. Persisting a queue would let a
  bot post stale "Onda S en ~8 s" — refused on purpose.
- **Predictions are model outputs.** No regional Vs30, site term fixed;
  `docs/ground-motion.md`'s confidence block applies verbatim to line 4. An
  official FUNVISIS intensity, when one exists, overrides all of it — and
  when the NET carries official values the bot will carry them; today no
  source publishes them.
- **One locale per message.** A community gets either es-VE or en-US, not
  both in one post; the parity requirement is that both exist and say the
  same facts, not that every server bilingualises its 3 a.m. alert.
- **Webhook only.** No slash commands, no bot-token gateway, no per-user DM
  settings. The MPR wrapper seam (§8) is where those belong.