# PWA and runtime resource model

## The problem

Electron apps (and any desktop wrapper that embeds Chromium) ship a browser
runtime per app and start several processes per window. With several such apps
open, the machine pays for multiple Chromium copies. We want one interface that
runs everywhere without that tax.

## What VREM ships instead

| Surface | Runtime | Browser engine |
|---|---|---|
| Browser / installed PWA (`apps/pc/apps/web`) | the user's browser | the browser's own engine, shared across its tabs/apps |
| Desktop (Windows) | Tauri 2 (`apps/pc/apps/desktop/src-tauri`) | system **WebView2** |
| Desktop (macOS) | Tauri 2 | system **WKWebView** |
| Desktop (Linux) | Tauri 2 | system **WebKitGTK** |
| Android | Native Android app + PWA option | system WebView / browser |
| Legacy Electron source (`apps/pc/legacy/`) | **not built, not shipped** | historical reference only |

Tauri does not bundle Chromium; it asks the OS for the webview that is already
installed and shares it. The PWA installed from Chrome/Edge/Safari runs in the
browser's existing process/cache model rather than launching a fresh browser
binary per app. Both surfaces load the same `@trem/core` React app.

## PWA implementation

- `apps/pc/apps/web/vremPwa.ts` is a zero-dependency Vite plugin:
  - injects manifest/apple/theme meta tags into `index.html`;
  - after the bundle is written, walks the emitted app shell (29 files,
    excluding `models/` and maps) and generates `sw.js` with a content-hash
    version (`vrem-shell-<hash>`), precaching all shell files (HTML, JS, CSS,
    fonts, icons, audio).
- Service worker strategies:
  - navigation → network-first, offline fallback to precached `index.html`;
  - hashed assets → cache-first;
  - `/data/*.json` → stale-while-revalidate;
  - `*.onnx` → cache-first in a separate `vrem-models-v1` cache;
  - `/stream`, `/alerts`, `/health`, `/records`, `/node`, `/felt`, `/push`,
    `/ingest`, `/eew` → never intercepted (live data must not be cached);
  - cross-origin requests (map tiles) → not intercepted.
- Update UX: new worker waits (`installed`); `register.ts` exposes
  `updateReady`; `PwaControls.tsx` shows the update banner; pressing
  «Actualizar ahora» sends `SKIP_WAITING`, waits for `controllerchange`, reloads
  once. No forced reload during an alert.
- Install UX: `beforeinstallprompt` saved in `register.ts`; `PwaInstallButton`
  appears in the bottom-left nav bar; iOS uses Share → Add to Home Screen
  (documented in the wiki).
- Manifest: `packages/core/static/manifest.webmanifest` with relative
  `start_url`/`scope` (`./`), standalone display, theme `#1f2025`, 192/512 +
  maskable 512 icons, apple-touch-icon, shortcut, categories.
- Runtime env detection (`lib/env.ts`): `initPwa()` only runs when `!inTauri`.

## Interface polish

- `globals.css`: `100dvh` root, safe-area insets for standalone/window-controls
  overlay, `touch-action: manipulation`, dark color-scheme, reduced-motion
  handling.
- Spanish `/es-VE` strings added to the bilingual i18n dictionary for install,
  update and offline states (with the retained zh-TW originals, satisfying the
  parity/leak suite).
- `PwaOverlay` is placed above the map (`z-4800`) and outside the inert app
  shell so offline/update notices stay accessible.

## Verification

- `cd apps/pc && bun run --filter @trem/web build` → emits `sw.js`
  (`PWA service worker written: 29 precached files, version <hash>`), manifest,
  icons, and injected meta tags.
- `cd apps/pc/packages/core && bun test` → 213 pass (includes `pwa.test.ts`:
  manifest installability fields, PNG signatures and required sizes, SW URL
  base handling, bilingual strings).
- `apps/pc/apps/desktop/src-tauri/tauri.conf.json`: product name VREM,
  identifier `me.xdfke.vrem`, bundle targets `all` (NSIS/MSI, app/dmg,
  deb/rpm/AppImage), `createUpdaterArtifacts: false` for unsigned CI builds,
  updater endpoint moved to VREM releases.
- `.github/workflows/artifacts.yml` builds the PWA zip and Tauri installers on
  macOS/Linux/Windows runners into the draft release.
