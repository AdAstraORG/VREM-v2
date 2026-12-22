# PWA y uso responsable de recursos

Uno de los problemas clásicos de las apps de escritorio basadas en Electron es que cada aplicación empaqueta y arranca su propio Chromium: cientos de MB en disco y varios procesos y cientos de MB de RAM por ventana. VREM evita ese modelo por dos caminos.

## PWA instalada desde el navegador

La PWA se instala con el botón **Instalar** o desde el menú del navegador. Al instalarse:

- Se ejecuta en el modo `standalone` del navegador que ya tienes (Chrome, Edge, Safari, Firefox).
- Comparte el motor, la caché y los procesos del navegador; no descarga un segundo navegador.
- Usa el **service worker** generado en el build para abrir sin conexión y actualizarse de forma controlada.

### Service worker

El plugin `apps/pc/apps/web/vremPwa.ts` genera `sw.js` al terminar el bundle:

- **Versión de caché** derivada de SHA-256 de la lista de archivos y tamaños; al desplegar una versión nueva, las cachés viejas se limpian en `activate`.
- **Precache** de la interfaz: HTML, JS, CSS, fuentes, iconos y sonidos. El modelo `.onnx` grande (si existe) se cachea en tiempo de ejecución, no en la instalación.
- **Estrategias por tipo de petición**:
  - Navegaciones: red primero, con `index.html` precacheado como respaldo offline.
  - Assets con hash: caché primero.
  - `/data/*.json`: stale-while-revalidate.
  - SSE y endpoints `/stream`, `/alerts`, `/health`, `/records`, `/eew`, `/node`, `/felt`, `/push`, `/ingest`: **nunca** pasan por la caché.
  - Mapas y tiles de otros orígenes: no se interceptan; los maneja la capa HTTP de la app.
- **Actualización**: el SW nuevo queda en estado `waiting`; la interfaz muestra **«Nueva versión lista — Actualizar ahora»** y solo entonces se envía `SKIP_WAITING` y se recarga. Nada se actualiza en medio de una alerta.

### Instalabilidad

- `manifest.webmanifest` con `display: standalone`, `start_url` y `scope` relativos, tema oscuro `#1f2025`, categorías y accesos directos.
- Iconos 192×192, 512×512, máscara 512×512 y `apple-touch-icon` 180×180.
- Metadatos `theme-color`, `apple-mobile-web-app-*` y `viewport-fit=cover`.
- La app muestra un botón de instalación en la barra inferior cuando el navegador ofrece `beforeinstallprompt`.

## App de escritorio Tauri

La app de escritorio usa **Tauri 2**, no Electron. El binario Rust abre el webview del sistema operativo:

| Sistema | Webview usado |
|---|---|
| Windows | WebView2 (Edge/Chromium del sistema, compartido) |
| macOS | WKWebView (Safari del sistema) |
| Linux | WebKitGTK del sistema |

Ventajas concretas frente a Electron o un Chromium empaquetado:

- Instalador mucho más pequeño (no lleva un navegador completo dentro).
- Menos RAM y menos procesos por app; no arranca un Chromium nuevo por cada ventana.
- Integración nativa para audio Rust, notificaciones, bandeja, atajos y actualización.
- La interfaz es la misma de la PWA; el código compartido vive en `packages/core`.

El directorio `apps/pc/legacy/` conserva la referencia histórica de Electron solo como documentación de portabilidad; **no se compila ni se publica**.

## Rendimiento de la interfaz

- El mapa usa MapLibre GL y datos geográficos servidos por el mismo origen.
- El modelo de intensidad ML pesado (si está presente) se ejecuta en un Web Worker para no bloquear el hilo de UI.
- Los componentes de React se renderizan solo cuando cambia lo que se muestra; la capa de estado de datos evita re-renders por cada latido SSE.
- El service worker sirve los assets locales desde caché con respuesta inmediata y reduce peticiones de red.
- En CSS se respetan `safe-area-inset-*`, `prefers-reduced-motion` y `touch-action: manipulation` para una experiencia nativa en móvil y escritorio.

## Verificar la PWA localmente

```bash
cd apps/pc
bun install --frozen-lockfile
bun run --filter @trem/web build
# servir dist con cualquier servidor estático (HTTPS o localhost)
cd apps/web/dist && python3 -m http.server 5173
```

En Chrome DevTools → *Application*: revisa Manifest, Service Workers, Cache Storage y prueba el modo offline.
