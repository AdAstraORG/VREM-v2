# PC client visual baseline (Wave 1b)

Captured 2026-10-15 from the **unmodified** TREM-Lite import at `a5cb33e`
(`chore(pc): import TREM-Lite unmodified as the PC client base`), web shell
(`bun run --filter @trem/web dev`, http://localhost:5173/TREM-Lite/), viewport
1440×900, zh-TW locale as shipped upstream, live Taiwan feed (TREM-Net
stations reporting, one event near the east coast during capture).

This baseline is the **contract** for the Wave 3 visual gate: the integrated
app is compared against these shots, per view. Anything the baseline shows and
the directive did not change must still be here, unchanged. A visual diff that
shows an unordered change is a finding — report it, don't fix it in passing.

| Shot | What it shows |
|---|---|
| `01-welcome.png` | First-launch welcome dialog: zh-TW copy, 「開始使用」 CTA, GitHub link, disclaimer 「資訊僅供參考…中央氣象署」. Taiwan map visible (blurred) behind. |
| `02-main-map.png` | Main live map: Taiwan land + counties, real-time intensity station markers (numbered bubbles 1–2), event epicenter marker (red X), left panel: alert box 「暫無生效中的地震預警」, max observed intensity (臺南市仁德區, 震度 0.1), max PGA (gal), intensity color ramp 1–7, bottom bar: clock, EEW·RTS badges, 設定/定位 buttons. |
| `03-earthquake-report-list.png` | Right-side drawer: 地震報告 list — CWA event reports with intensity numeral badge, region (花蓮縣豐濱鄉…), magnitude (M3.5–M6.0), timestamps, 重播 (replay) button on the focused report. |
| `04-settings-panel.png` | Settings dialog, 一般 tab: 測站 picker (臺南市 > 仁德區), 地圖 section (無地震時顯示 = 地震報告; 自動縮放到事件 toggle). Sidebar nav: 一般/警報/音效/關於. |
| `05-settings-alerts.png` | Settings dialog, 警報 tab: 語音播報 toggle (語音 section) — speech broadcast for EEW, intensity-difference, and report content. |

Known upstream traits Space Bunny pre-flagged, visible here: font
`NotoSansTC-subset`; Taiwan regions shipped via `region.json`. At the Wave 3
gate these become leak detectors: any zh-TW string or Taiwan region name
surviving the language lane lands here first as a diff.
