# apps/pc — the es-VE language lane: inventory and key scheme

**Status: preparation only. This is not the lane.** Per the owner's serial order
(2026-10-15), the language sweep is **step 4 of 4** — single writer, after the
NET binding and after the map. Nothing here is applied; this document exists so
that step 4 is mechanical rather than improvised.

The scope exception was granted: a **minimal key-based i18n layer, es-VE by
default, zh-TW retained as data**, no UI switcher yet.

---

## 1. The measured inventory

`packages/core/src` contains **no i18n system at all** — no locale bundles, no
language config in `lib/constants.ts` or `lib/variable.ts`, no switcher anywhere.
Every user-visible string is a literal in component or feature code, e.g.
`{ id: "general", label: "一般" }` (`features/settings/SettingsApp.tsx:41`).

### Classification is by call site, not by file

The first useful finding is a trap. Excluding whole files by name — the obvious
way to honour *"the logger/eventLog/perf strings stay Chinese"* — **gives the
wrong answer**, because developer-facing strings are not confined to log files.
For example `features/data/data.ts` is a data feature, but these are `log.info`
calls and never reach a volunteer:

```ts
data.ts:258  "休眠模式生效：rts 只收有測站觸發的資料，eew／intensity 照常即時"
data.ts:259  "視窗叫回：立即切回 live 模式"
```

So the rule applied is **call-site based**: a CJK literal inside a
`log|logger|logStore.info|warn|error|debug` call, or in a comment, is out of
scope. Everything else is in.

### Counts — re-measured with a parser, on `main @ a0836b3`

The first sweep used a regex over lines. That was wrong twice over: it shredded
multi-line template literals into fragments, and it counted comment prose. This
sweep parses each file with the TypeScript AST (`ts.createSourceFile`) and walks
string and template nodes, so comments are trivia rather than findings and a
template stays one finding.

| Measure | regex @ `e63e78b` | **parser @ `a0836b3`** |
|---|---|---|
| Volunteer-visible occurrences | 191 | **226** |
| …distinct strings | 164 | **195** |
| …files | 20 | **20** |
| Log / out of scope | 96 | 218 occurrences, 208 distinct |

Files scanned: 38. CJK literals of any kind: 444.

The parser finds **35 more** occurrences than the regex did, not fewer — which
is the tell that template-literal capture matters more here than comment
exclusion. The log total rises for the same reason: long `log.info` template
calls were previously counted one fragment at a time.

Two files left the lane's set since the regex sweep: `lib/constants.ts` (0 CJK;
the intensity tables are MMI now) and, in practice, `features/map/map.ts`.

**The classifier was audited, not trusted.** Spot-dumping one file shows the
split is real rather than assumed — `dataHttp.ts` LOG rows are genuine
`log.info()` calls (交接完成, 啟動即時連線, 網路恢復); its VIS rows are genuine UI
strings (沒有收到任何資料, 尚未取得測站資料).

### The translation weight, per file

```
 83  features/settings/SettingsApp.tsx     6  overlays/TimeBar.tsx
 28  lib/speechClient.ts                    6  overlays/WarningBanners.tsx
 22  lib/notificationClient.ts              5  features/settings/StationPicker.tsx
 18  features/data/dataHttp.ts              4  features/data/data.ts
 18  preview.tsx                            4  features/focus/focus.ts
 12  overlays/EewInfoBox.tsx                3  overlays/NavBar.tsx
  7  features/pip/PipView.tsx               3  overlays/ReportPanel.tsx
```

The shape matches what the baseline screenshots show: settings is the heaviest
single surface, and `preview.tsx` — GLM's live map harness — is the runner-up.

### `preview.tsx` measured: dev-only, so 18 strings leave the sweep

Its own header claims *"Not shipped (dev-only entry)"*. A comment is not a
measurement, so two independent checks:

1. **Build inputs.** `packages/core/vite.config.ts` lists exactly three —
   `index.html`, `pip.html`, `settings.html`. `preview.html` is not among them,
   so `preview.tsx` cannot be an entry.
2. **The built bundle.** After a clean `bun run build:core`, `dist/` contains
   only those three HTML files, and `preview.tsx`'s unique mock value
   (`歸仁區`) appears in **no** dist asset.

Both agree, so under the owner's criterion — *"excluded if and only if you
measure it is dev-only"* — **`preview.tsx` is excluded and its 18 occurrences
leave the sweep.** Re-scanned with it removed, the working figure becomes
**208 occurrences / 185 distinct / 19 files** (its 18 occurrences held 10
distinct strings, so the distinct count does not fall by 18).

### But the same check found something that is *not* dev-only

`preview.tsx` is genuinely unbuilt. **`PipView.tsx` is not**, and it carries
Taiwan mock data in production:

```ts
PipView.tsx:14   const [data, setData] = useState<PipPayload>(() => previewPayload());
PipView.tsx:66   const state = new URLSearchParams(window.location.search).get("state");
```

`pip.html` **is** a production build input, so `previewPayload()` ships. Its
mock place names — 花蓮縣秀林鄉, 宜蘭縣南澳鄉, 臺東縣海端鄉 — are confirmed present
in `dist/assets/pip-*.js`, reachable at `pip.html?state=trigger|eew|cancel`.

This is **not copy**, so it is not this lane's to translate: it is Taiwan *data*
in a shipped bundle, which belongs to the binding lane, and it is exactly the
residue the Wave 3 visual gate exists to catch. Recorded here because the
measurement was requested for `preview.tsx` and the honest answer is that the
dev-only surface is clean while a production one next to it is not.

The remaining `PipView.tsx` strings stay in the sweep on their own merit.

### Two surfaces that arrived with step 2

- **`features/data/dataHttp.ts` — 18 volunteer-visible strings**, in the file
  DeepSeek rewrote for the SSE swap. They are connection-state messages a
  volunteer reads: 沒有收到任何資料, 內沒有收到任何訊框，放棄這條連線, 尚未取得測站資料.
  That file is now simultaneously a binding-lane file and a language-lane
  string surface.
- **`vrem/stream.ts:139`** — `` `${evt.type} 的 data 不是一筆 record` ``. Small,
  but it matters more than its size, because **diagnostic `why` strings are
  rendered**: `overlays/TimeBar.tsx:82` does `why={title("EEW", eew.ok, eew.why)}`.
  So a `why` is not developer-only by default. Whether *this* one reaches the
  TimeBar is unverified; the pattern is the finding.

### Two named surfaces beyond plain labels

- **Product identity — 4 code sites**: `lib/windows.ts:26,45` and
  `overlays/WebWelcome.tsx:9,43`. Per the brief these become VREM naming, while
  the ExpTechTW attribution **stays** in the about screen.
- **Speech — 25 CJK lines** in `lib/speechClient.ts`. This is not decoration:
  it is the TTS text, and it is a **Spanish voice selection** question as much
  as a translation one. Flagged by DeepSeek: glyphs are converted *back* into
  Chinese words for the synthesiser, so the string layer and the voice layer
  must change together or the app reads Spanish text aloud in a Chinese voice.

---

- `lib/constants.ts` — **0 CJK lines remain**; the intensity tables are now MMI.
  No longer in this lane's file set, which removes one collision point.
- `features/map/map.ts` — 11 CJK lines remain, and its intensity labels now
  *derive* from `INTENSITY_LIST` rather than carrying a fourth table.
- `lib/speechClient.ts` — still 25; the binding touched the file but not the
  speech strings, which are the copy this lane owns.

## 2. Key scheme

Keys are namespaced by surface, dotted, lowercase, stable:

```
ui.settings.general.label
ui.settings.alerts.tooltip
state.reconnecting
report.empty
update.restartNotice
```

Rules:

- The key names the **meaning**, never the source language. `ui.settings.general.label`,
  not `ui.settings.zhongwen`.
- `zh-TW` values are retained **as data** — the same key carries the original
  string — so upstream's text is recoverable and the fork loses nothing.
- `es-VE` is the default; a missing `es-VE` value must **fail loudly**, the same
  way `web/`'s i18n treats a missing label. Silent fallback to zh-TW would put
  Chinese back on a volunteer's screen, which is the exact leak Wave 3's visual
  gate checks for.

### Intensity: zero new strings

Per the accepted split, intensity wording is **already written and already
correct** on `main`:

- `physics/mmi.ts:84` `MMI_DESCRIPTION_ES` — the twelve FUNVISIS bands.
- `web/src/i18n.ts` — tiers already phrased in roman numerals.

This lane **wires existing words to what DeepSeek's mapping emits**. It does not
author intensity copy. DeepSeek owns the `INDEX_TO_MMI` → label direction, which
is why `5弱/5強` and the `INTENSITY_LIST` table are not in the key scheme at all.

---

## 3. Open edges for the owner

1. **`tauri.conf.json` carries 4 more identity sites** — `productName`
   (`"TREM-Lite"`), `shortDescription`, `longDescription`, and the window title.
   Changing `productName` changes the **installed application and installer
   name**; changing `identifier` (`com.exptech.trem-lite`) affects upgrade
   paths. Renaming the visible strings is a language edit; renaming the package
   identity is a distribution decision. **Not decided here.**
2. **Emoji are locale-neutral and stay**: `🚨 緊急地震速報`, `🔔 長週期地震動`.
   Only the CJK half is translated.
3. **No switcher**, per the ruling. The zh-TW files stay *secondary-able* — the
   data is retained — but nothing exposes it. Wave 3's visual gate therefore
   expects **no zh-TW on default surfaces**, which this lane satisfies.

### Verified while re-measuring: the SSE staleness window is sound

Checking the connection-state strings in `dataHttp.ts` raised a hypothesis that
the client would declare the stream dead during a quiet period. **The
hypothesis is wrong, and the check is worth recording so nobody re-raises it.**

- `dataHttp.ts:56` `STALE_MS = 90_000`.
- `net/src/index.ts:312` `HEALTH_INTERVAL_MS = 30_000`, and its single
  `setInterval` broadcasts `{type:"health"}` plus node health every tick.

So the stream is **not** silent — it emits a health frame every 30 s — and 90 s
is three missed ticks of slack. That is correct, defensive design, not a bug.
The earlier premise that "`/stream` sends no heartbeat" is still literally true
(there is no ping frame and no timestamp) but is **not** operationally
consequential, because frame arrival is the liveness signal.

Two small residue items in `dataHttp.ts`, both DeepSeek's file and neither
urgent:

- `dataHttp.ts:73` comments *"伺服器固定 60 秒送一次"* — the server sends every
  **30 s**, not 60 s. `PING_GAP_WARN_MS = 75_000` is still safe against a 30 s
  cadence; only the stated cadence is stale.
- `PING_SKEW_WARN_S = 5` warns on clock skew against a frame that carries no
  timestamp, so it can never fire. It is the leftover of the archived N30 clock
  question, dead by construction rather than by accident.

Neither is in this lane. They are recorded because a future reader comparing
the client against `net/` will otherwise find the same apparent contradiction.

---

## 4. Not this lane

| Concern | Owner |
|---|---|
| Intensity labels (`INDEX_TO_MMI` → display) | DeepSeek — landed in `1b03ca9` |
| Taiwanese station/place **data values** in the wire types | Binding lane — data is not copy; translating it here would fake the binding |
| Map bounds, Venezuelan grid | GLM |
| `estimate.ts` physics swap | DeepSeek, after the grid |

---

## 5. Collision note

Step 4 is last *because* this lane touches files the other lanes own —
`features/data/dataHttp.ts`, `features/data/data.ts`, `lib/types.ts`,
`vrem/stream.ts`. Running it in parallel guarantees a collision; serialising it
is what makes a single writer possible.

`lib/constants.ts` and `features/map/map.ts` have left the set — the former holds
no CJK, the latter's labels derive from `INTENSITY_LIST`. The overlap shrank
relative to what the ordering was written against, but `dataHttp.ts` **grew into
it**: it was a binding file and is now also a language surface with 18
volunteer-visible strings.

**Re-measure immediately before writing.** Done twice now — regex at
`e63e78b`, parser at `a0836b3` — and it will be one step-3 merge stale again by
the time step 4 runs. The scanner is a throwaway AST walk, not a committed tool;
re-running it costs one `bun install` and one script.

**Confirmed stable across step 3.** Re-measured at `main @ b11943f` (the
`estimate.ts` swap): **226 / 195 / 20, unchanged**, with an identical
per-file distribution. Step 3 is *invisible* to this lane — `vrem/area.ts` (187
new lines) contributes zero CJK, and the diff adds exactly one CJK literal,
the calibration-provenance summary in `estimate.ts`, which is log-classified.
Total CJK moved 444 → 446, all of it out of scope.

After the `preview.tsx` exclusion measured below, the figure step 4 works from
is **208 / 185 / 19**.

That also means the two commits queued ahead of step 4 should not move these
numbers: deleting the ONNX model removes no string, and the `dataHttp.ts`
hygiene commit removes dead code and corrects a comment, neither of which is a
volunteer-visible literal. So **226 / 195 / 20 is the working figure for step 4**,
verified twice — but re-measure anyway, because the cost is one script.

### A note on provenance vocabulary

Step 3's new log line reads 校準 / 未校準 — calibrated / uncalibrated, the exact
provenance concepts the binding is required to surface. Their Spanish already
exists: `web/src/i18n.ts` carries "calibración parcial para Venezuela (N18)", and
the Android app renders these through `ReasonLabels` as code + Spanish label.
This is the **third** time the Spanish for a needed concept turned out to be
already written — after `MMI_DESCRIPTION_ES` and the roman-numeral tiers. The
pattern holds: this lane wires words that exist, and authors almost none.

The one surface that cannot shrink is `lib/speechClient.ts`: the binding edited
the file and deliberately left the speech copy, which is this lane's to write.