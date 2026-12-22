# PWA y uso responsable de recursos

Uno de los problemas clásicos de las apps de escritorio basadas en Electron es que cada aplicación empaqueta y arranca su propio Chromium. VREM lo evita por dos caminos: la app de escritorio es **Tauri 2** (webview del sistema) y además se publica una **PWA instalable** para navegador.

## VREM-Client de escritorio (Tauri)

| Sistema | Webview usado |
|---|---|
| Windows | WebView2 (compartido con el sistema) |
| macOS | WKWebView (Safari del sistema) |
| Linux | WebKitGTK del sistema |

No se empaqueta ningún navegador completo: instalador más pequeño, menos RAM y menos procesos por app. El binario Rust maneja el estado HTTP, el protocolo TCP GlobalQuake v15, el descubrimiento UDP y la persistencia de ajustes.

## PWA instalable (misma interfaz)

- `public/manifest.webmanifest` con `display: standalone`, `start_url` y `scope` relativos, tema `#090d13`, iconos 192/512/maskable y `apple-touch-icon`.
- El plugin `tools/pwa_plugin.mjs` genera `sw.js` al compilar: versión derivada de SHA-256 de la lista de archivos, precache de la interfaz (54 archivos: HTML, JS, CSS, iconos, clips; excluye el archivo PMTiles de 54 MB), y limpieza de cachés viejas.
- Estrategias: navegación red-primero con respaldo `index.html`; assets caché-primero; `/__*` y `/api/*` nunca se cachean; `.pmtiles` y peticiones `Range` pasan directo al navegador.
- Actualización controlada: el service worker nuevo espera y la interfaz muestra «Nueva versión lista — Actualizar»; solo entonces se envía `SKIP_WAITING` y se recarga.
- Botón «Instalar app» cuando el navegador ofrece `beforeinstallprompt`; aviso de modo sin conexión.

En modo navegador de producción, VREM-Client llama directamente a los endpoints CORS de VREM-Proxy (`http://<servidor>:8720/__proxy_status` y `/__live_feed`). En desarrollo (`npm run dev`) usa el middleware de Vite equivalente.

## Verificar la PWA localmente

```bash
cd VREM-Client
npm ci
npm run build          # genera dist/sw.js y precachea la interfaz
npx vite preview       # o servir dist/ por HTTPS/localhost
```

En Chrome DevTools → Application revisa Manifest, Service Workers y Cache Storage; prueba el modo offline.
