# Audio alerting — the countdown ingredient

**Status:** shipped in the web client (Phase 3, `agent/voice`), as a spoken
countdown engine, with the wording still a proposal (§7.3.1) and the TTS-engine
question still open (§7.3.2). What this document records below is unchanged:
the finding, the prototype pipeline and the licence boundary. What follows
here is what actually shipped.

## 0. What shipped — the spoken countdown in `web/src/audio/`

The web client now speaks the countdown out loud, no screen and no
interaction needed, driven by the `/stream` records it already consumes:

* `grammar.ts` — the §3 long-countdown schedule exactly: the first announced
  value in full, multiples of ten in full, the final ten digit by digit, a
  ping (not a word) in between, one arrival cue at zero. Whole phrases per
  §7.1; the committed wording is repeated character-for-character from
  `assets/audio/es-VE/lines.txt`, and a test re-parses `lines.txt` and fails
  the build if the two drift. Values the table does not cover (a first value
  like 27) get a generated whole-phrase Spanish numeral — still one string in
  one utterance, never clip assembly.
* `gate.ts` — the speak-gate. Relevance is the predicted intensity at the
  listener's own point (`predictAt` — the same model the detail panel and the
  felt-area layer read), speaking for `DEFAULT_TIERS`' `soft` (MMI IV) and
  `alert` (MMI V+), never below. The S-arrival comes from the shared
  iasp91 table (`physics/countdown.ts`) — the voice, the map rings and the
  panel cannot disagree. The speak window is 90 s, the reference countdown's
  own validity rule.
* `engine.ts` — the state machine. A run starts at detection (announcement,
  then the first value in full); ticks are clock-driven and de-duplicated on
  the last value announced; a climbing ETA is a revision spoken in full; a
  cancellation stops the run and kills the utterance in flight; an event
  detected beyond the window is held unstarted and promoted at the 90 s line;
  a snapshot replay of an already-arrived event never speaks.
* `backend.ts` — Web Speech API first. The degrade is honest: no synthesis,
  or no es/en voice installed, means NOTHING is spoken — pings included — and
  the reason is surfaced once in the notice log. The ping is the §8.3
  licence-clean sound synthesised live with WebAudio; no audio asset is
  committed.
* `wire.ts` — one mute toggle in the map's control row (persisted in
  `localStorage`; muting cancels in-flight speech and resumes in full on
  unmute), the degrade notices, and a visibility-change resync for
  background-tab timer throttling.

Decisions this lane made (all inside the doc's frame): the phrases follow the
picked voice, so a run never mixes languages — the voice ranking is exact
`es-VE`, then any Spanish voice, then English (the app's own fallback), and
with none of those the engine stays silent; a Venezuelan countdown with only
an English voice installed speaks English rather than Spanish text through an
English voice. `main.ts` gained eleven additive lines: the import, the
handle, and the calls feeding records, point and locale changes.

Known limits, honestly: some browsers refuse speech before a first user
gesture, and background tabs throttle timers — the countdown recovers on
return, but a phone screen-off is a delivery problem (§7.3.5), not an audio
one. The rendered-WAV prototype path (§5, §7.2) stays exactly as documented:
untracked, blocked on the wording review, and still the right shape for
environments without Web Speech.

**Where it came from.** `D:\dev\gq-countdown-cn` — a Java `-javaagent` plugin
for GlobalQuake that speaks a spoken countdown before the S-wave arrives. It is
part of the legacy estate inventoried in
[`legacy-inventory.md`](./legacy-inventory.md) §5, and until now it was filed
under "TV display / Java agent" and not looked at as an alerting *mechanism*.

This document records what it actually does, how to run it, and what VREM
should take from it.

---

## 1. Why this is an ingredient we had not counted

VREM's plan for reaching a person is: P2P relay, chat bots, phone push, felt
reports (ROADMAP Phase 3). All of those are *messages* — they arrive and then
someone has to read them.

The countdown is not a message. It is a **continuous, pre-arrival, spoken
state** that needs no screen and no interaction: the user is told, out loud,
how many seconds remain until the shaking starts, and it keeps talking until
the shaking arrives. For a system whose entire value is the seconds before the
S-wave, that is a different and arguably better delivery channel than a
notification.

It also degrades well: the same audio can come out of a phone, a TV, or a
speaker in a stairwell, and it works for someone who cannot look at a screen.

---

## 2. Running it

Everything below is run from `D:\dev\gq-countdown-cn`. The jar is already built
at `build\gq-countdown-cn.jar` and needs Java 21 (Temurin 21.0.8 is installed).

### 2.1 The full countdown, from the first detection (what we asked for)

```powershell
java -cp build\gq-countdown-cn.jar net.globalquake.plugin.Preview --simulate 30 --long
```

This walks an ETA of 30 s down to 0 **through the plugin's real guards**, with
audio, one second per tick, and takes about 31 s. It is the only command in
this document that needs nothing but Java.

Add `--quiet` to print the plan instead of playing it (instant, useful for
checking a change).

### 2.2 The two modes

`longCountdown` in `%APPDATA%\GlobalQuake\gqcn.properties` selects between them:

| mode | value | what you hear |
|---|---|---|
| GlobalQuake's default | `false` | silence until ETA 10, then 10…1, then arrival |
| the original app's | `true` | speaks from the first detection, then every ten seconds, ticking in between |

**The live config is already set to `longCountdown = true`.**

### 2.3 Other entry points

```powershell
# hear the final ten seconds only (no --long)
java -cp build\gq-countdown-cn.jar net.globalquake.plugin.Preview

# every clip is real audio and a mixer accepts its format
java -cp build\gq-countdown-cn.jar net.globalquake.plugin.Preview --check 0

# the seconds -> clips mapping
java -cp build\gq-countdown-cn.jar net.globalquake.plugin.Preview --list
java -cp build\gq-countdown-cn.jar net.globalquake.plugin.Preview --mapping

# play named clips
java -cp build\gq-countdown-cn.jar net.globalquake.plugin.Preview --clip alert arrive

# rehearse the WHOLE path inside a running GlobalQuake, synthetic quake and all
.\test.ps1 -Long
```

`test.ps1 -Long` is the faithful one: it drops a synthetic M6.5 quake into the
running client, so the intensity gate, the ak135 ETA, the hooks and the audio
are all the real code. `Preview` bypasses GlobalQuake entirely.

---

## 3. The grammar — what actually gets spoken

Two functions in `CnCountdown` decide everything.

`parts(n)` — the countdown itself:

| ETA | clips | meaning |
|---|---|---|
| `n <= 0` | `arrive` | 地震到达 — the S-wave arrived |
| `n < 10` | the digit `1`…`9` | 九, 八, … |
| `n == 10` | `10` | 十 |
| `n % 10 != 0` | `ding` | a tick, not a word |
| `n >= 100` | `(n/100)xx` | 二百 |
| otherwise | `(n/10)x` + `x0` + `second` | 30 → 三 + 十 + 秒 |

`longParts(n, first)` — only the **first** announced value is spelled in full
(`2x + x5 + second` = 二十五秒). After that, multiples of ten are spelled and
every second between them is a `ding`.

So the observed run of `--simulate 30 --long` is exactly:

```
eta 30  三 十 秒        "thirty seconds"     spoken in full
eta 29 .. 21   ding     ping ×9
eta 20  二 十 秒        "twenty seconds"
eta 19 .. 11   ding     ping ×9
eta 10  十              "ten"
eta 9 .. 1   九 八 七 六 五 四 三 二 一
eta 0   arrive         地震到达   "the earthquake arrived"
```

Constants: `MAX_SECONDS = 10`, `TICK = "ding"`, `ARRIVE = "arrive"`.

`announce()` de-duplicates on the last value announced — the scheduler calls it
five times a second — and treats an ETA that **climbs** as a revision: the new
value is spoken in full again rather than falling back to a bare tick.

---

## 4. What fires it — "shaking is expected"

The countdown is not driven by magnitude or distance. It is driven by the
**estimated intensity at the listener's own location** passing the configured
alert threshold. That is the same condition that plays `felt.wav`
("shaking expected at your home location"), and it is why the countdown and the
announcement start together.

The plugin fills four of GlobalQuake's sound slots:

| slot | fires when |
|---|---|
| `intensify.wav` | the first, milder alert — before the shaking threshold |
| `eew_warning.wav` | high certainty, MMI VI+ on land |
| `felt.wav` | shaking expected at your location — **starts the countdown** |
| `felt_strong.wav` | strong shaking expected |

A large event can trip all four within seconds, which is why each slot gets a
different line: the same sentence four times would stutter.

The ETA itself comes from GlobalQuake's ak135 travel-time table, so "eta 20"
means the S-wave is twenty seconds out, not a guess.

---

## 5. The audio pipeline

Two small Python scripts, both worth keeping.

**`tools/say.py`** renders a `name = text` file into 44.1 kHz mono 16-bit WAV
via `edge-tts`:

```powershell
python tools\say.py lines.txt out_dir --voice es-VE-SebastianNeural --target-db -16.0
```

Three things it gets right that a naive version does not:

1. **Level matching.** edge-tts output is wildly uneven — the same voice lands
   between −4 dB and −21 dB peak depending on the syllable, so quiet digits are
   simply inaudible next to loud ones. Every clip is matched to a target *mean*
   volume (−16 dB) with a limiter at −1.5 dBFS. Mean, not LUFS, because the
   digits are shorter than the 400 ms EBU R128 integration window.
2. **Silence trimming.** Leading and trailing silence is removed and a small
   pad put back, so clips butt together cleanly.
3. **A cache key that includes the voice.** Switching voice leaves the wording
   identical, so a text-only cache key would keep the old renders.

**`tools/compose.py`** joins clips into one WAV, because GlobalQuake plays one
file per slot while the original app assembled its announcement at runtime:

```powershell
python tools\compose.py -i dir -o out.wav ding:500:150 ding:500:150 ding:500:400 alert
```

Each argument is `name:trim_ms:gap_ms`. Trimming the one-second `ding` to
500 ms is what turns it into a ping.

### 5.1 Two gotchas found while running this

* **edge-tts 7.2.8 is broken and fails with a 403.** The WSS synthesis endpoint
  rejects it: `WSServerHandshakeError: 403 ... speech.platform.bing.com`. The
  clock is not the cause (local and remote agreed to the second). **7.3.1
  works.** `edge-tts.list_voices()` succeeds on the old version, so the failure
  looks like a network problem when it is not — only synthesis is affected.
* **edge-tts is installed under Python 3.14** (`C:\Python314`), while `python`
  on PATH is 3.13. `python tools\say.py` therefore fails on the import. Use the
  full path.
* `ffmpeg` / `ffprobe` are required by both scripts (8.1.2 present).

---

## 6. Licence — what may be reused and what may not

This is the part that constrains the design.

| asset | status |
|---|---|
| `assets/gqcn/{0,1}/*.wav` | **Quarantined.** Converted from OXWU / Di Niu Wake Up 4.2.0. Not redistributable; already gitignored. |
| Anything derived from `GlobalQuake.exe` | **Quarantined.** The GQ EULA forbids reverse engineering and redistribution. |
| `tools/say.py`, `tools/compose.py` | **Clean.** Ours; the only GQ-specific thing in them is the clip *naming*, not the code. |
| Rendered TTS output | Ours by construction — our text, rendered locally. |

**The transferable thing is the pipeline and the grammar, not the audio.** Any
VREM clip must be rendered from our own wording; the OXWU `ding` in particular
must be replaced (see §7.3).

---

## 7. What VREM should take

### 7.1 The design finding: Spanish does not decompose like Chinese

This is the important one, and it is easy to miss.

The Chinese plugin gets away with **12 clips for any ETA** because 三十秒 is
three independent syllables: `3x` + `x0` + `second`. That economy does not
transfer. Spanish "treinta segundos" is a single phrase; "veinticinco segundos"
is one word; "veintiún segundos" changes the form of the numeral. There is no
prefix/unit/word split to exploit.

So a VREM countdown stores **whole phrases per value**, not a compositional
grammar. That is cheaper than it sounds, because long mode only ever *speaks*
a handful of values:

```
30, 20, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, arrival cue
```

Everything between them is a ping. Thirteen phrases and a ping is the entire
vocabulary — which is what §7.2 renders.

### 7.2 The prototype

`assets/audio/es-VE/` (untracked — see §7.4) holds a working es-VE set rendered
with the pipeline above:

* `lines.txt` — the wording, editable, with the reasoning inline
* `30.wav`, `20.wav`, `10.wav`…`1.wav`, `arrive.wav` — the spoken values
* `eew_warning.wav`, `felt.wav`, `intensify.wav`, `felt_strong.wav` — the announcements
* `ping.wav` — a **licence-clean** ping, synthesised with ffmpeg rather than taken from OXWU
* `countdown-30s.wav` — the whole 30→0 run composed into one file (30.8 s, 44.1 kHz mono), for listening

Voice: **`es-VE-SebastianNeural`** (Venezuelan Spanish, male).
`es-VE-PaolaNeural` is the female alternative. Both are first-class edge-tts
voices — 45 Spanish voices exist, including 2 for Venezuela.

### 7.3 Open decisions

None of these should be settled by whoever built the prototype.

1. **The wording.** `alerta de sismo`, `se esperan sacudidas`, `mantén la
   calma`, `aléjate de las ventanas`, `llegó el sismo` are placeholders. This
   is the text a person hears while an earthquake is arriving — it needs review
   by someone writing for a Venezuelan audience, and probably testing with real
   people. It is a safety surface, not a string.
2. **The TTS engine.** edge-tts is a free Microsoft service with no uptime
   promise and no SLA — and it *did* break under us during this session (§5.1).
   For a public-safety system that is a dependency worth questioning. Options:
   self-hosted (Piper, Coqui), a commercial voice, or a recorded human voice.
   The pipeline around it does not change either way.
3. **The ping.** Synthesised here; a designed sound effect would be better.
4. **Where it lives.** The prototype is in `assets/audio/`, which is a new
   top-level directory and a structural decision this doc does not make.
5. **Delivery.** This is the same audio problem as Phase 3 (phone push, bots) —
   whether the countdown is spoken by the client, the OS, or a speaker is a
   delivery decision, not an audio one.

### 7.4 Not committed

The prototype is **untracked on purpose.** Committing it would mean committing
alert wording that has not been reviewed and a new top-level `assets/`
directory. It is here to be listened to and decided on. The reproducible part —
`lines.txt` plus the two commands in §5 — is what actually needs to survive;
the WAVs can always be re-rendered.

---

## 8. Reproducing the prototype

```powershell
# 1. edge-tts must be 7.3.1 or newer (7.2.8 returns 403), under Python 3.14
C:\Python314\python.exe -m pip install --target D:\tmp\etts "edge-tts==7.3.1"

# 2. render the spoken values
cd D:\dev\gq-countdown-cn
$env:PYTHONPATH = "D:\tmp\etts"
C:\Python314\python.exe tools\say.py <VREM>\assets\audio\es-VE\lines.txt `
    <VREM>\assets\audio\es-VE --voice es-VE-SebastianNeural --target-db -16.0

# 3. a licence-clean ping (0.18 s, 1 kHz, faded)
ffmpeg -f lavfi -i "sine=frequency=1000:duration=0.18" `
    -af "afade=t=in:st=0:d=0.005,afade=t=out:st=0.05:d=0.13,volume=-8dB" `
    -ar 44100 -ac 1 -c:a pcm_s16le ping.wav

# 4. compose the whole 30 -> 0 run
C:\Python314\python.exe tools\compose.py -i <VREM>\assets\audio\es-VE `
    -o <VREM>\assets\audio\es-VE\countdown-30s.wav `
    30 ping:0:820 ...x9 20 ping:0:820 ...x9 `
    10:0:600 9:0:600 8:0:600 7:0:600 6:0:600 5:0:600 4:0:600 3:0:600 2:0:600 1:0:600 arrive
```

---

## 9. One caution about the live machine

`gqcn.properties` currently has `tvEnabled = true` (mode `page`). The TV
subsystem therefore runs during any `Preview` too, and logs `tv: page tick N`.
It did not error, but if you are only testing audio, expect the TV path to be
active as well.
