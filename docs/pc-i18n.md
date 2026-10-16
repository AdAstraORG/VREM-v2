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

### Counts (measured, not estimated)

Measured on **`main @ e63e78b`**, i.e. after the NET binding merged. The merge
changed this lane's inputs, so the numbers are stated post-merge:

| Measure | Count |
|---|---|
| **Volunteer-visible quoted literals** | **191 occurrences** |
| …distinct strings | **164** |
| …files touched | **20** |
| Excluded: comments + logger call sites | 96 |

Pre-merge these were 198 / 171 / 21. The binding's own commits cleared seven
strings, and one file left this lane's set entirely:

Raw CJK *run* counting gives a larger and misleading number (1,248 runs across
50 files) because it counts unquoted fragments, template-literal interiors and
comment prose. 164 distinct strings is the real translation weight.

**Known limit:** template literals spanning several lines are split by this
extraction into fragments (e.g. `} 報 ${kind} M${e.eq?.mag ?? `). The count is
therefore accurate for single-line quoted literals and an *under*-count for
multi-line templates. Step 4 should re-measure with a proper parser — and
**must re-measure again**, because both the binding and the map lanes change
these files underneath it. This document was re-measured once already: the
binding merge moved it from 198/171/21 to 191/164/20.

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
`lib/constants.ts`, `features/map/map.ts`, `features/data/data.ts`,
`features/data/dataHttp.ts`, `lib/types.ts`. Running it in parallel guarantees a
collision; serialising it is what makes a single writer possible.

**Re-measure immediately before writing.** After the binding merge
`lib/constants.ts` holds zero CJK and has left the file set, and `map.ts` is
down to 11 lines — so the overlap is smaller than planned and the numbers above
are already one merge stale. The one file set that cannot shrink is
`lib/speechClient.ts`: the binding edited it but left the speech copy, which is
this lane's to write.