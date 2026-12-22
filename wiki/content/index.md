# VREM Wiki

**VREM** (*Venezuela Real-time Earthquake Monitoring*) es una plataforma comunitaria de monitoreo y alerta sísmica temprana. Corre en compañía de las agencias oficiales: no inventa magnitudes oficiales, pero reduce la zona ciega de detección con nodos ciudadanos, relays redundantes y física verificada.

> Esta wiki es documentación técnica y operativa. Ante un sismo fuerte, sigue siempre las indicaciones de **FUNVISIS** y **Protección Civil**. VREM es información referencial.

## Qué puedes hacer hoy

- **Instalar la PWA** en Android, iOS, Windows, macOS o Linux desde el navegador, sin descargar un Chromium extra.
- **Descargar la app de escritorio** (Tauri + webview nativo del sistema) para Windows, macOS y Linux.
- **Levantar tu propio servidor** con un solo comando Docker: imagen multi-arquitectura, PWA incluida, SSE en vivo y API de EEW de una estación.
- **Conectar nodos** (teléfonos o estaciones Raspberry Shake/SeedLink) y reportar «¿lo sentiste?».
- **Auditar** las matemáticas: atenuación calibrada con 32 pares del archivo de EarthScope, física en TypeScript y Rust, y un estimador EEW nativo sin runtime de machine learning.

## Enlaces rápidos

| Quiero… | Ir a |
|---|---|
| Instalar en mi teléfono o PC | [Instalar VREM](instalar.html) |
| Levantar el servidor con Docker | [Servidor con Docker](servidor-docker.html) |
| Entender la EEW de una sola estación | [EEW de una estación](eew-nativa.html) |
| Ver la API y el flujo SSE | [VREM-NET (Rust)](vrem-net.html) |
| Revisar la física y sus límites | [Física y atenuación](fisica.html) |
| Contribuir o correr las pruebas | [Desarrollo y pruebas](desarrollo.html) |

## Arquitectura en una imagen

```text
Fuentes oficiales (USGS · EMSC)      Nodos ciudadanos (teléfono · SeedLink)
             │                                      │
             └──────────────┬───────────────────────┘
                            ▼
                 VREM-NET (Rust, puerto 8787)
        fan-in · normalización · SSE · EEW nativa · PWA
                            │
        ┌───────────────────┼─────────────────────┐
        ▼                   ▼                     ▼
   PWA instalable     App Tauri (Win/mac/Linux)   Bots / push / P2P
```

## Principios

1. **Una fuente, un poller.** N clientes nunca se convierten en N peticiones a la agencia oficial.
2. **Los números llevan su procedencia.** Una magnitud de una estación siempre viaja marcada como no calibrada.
3. **La ausencia de datos no es ausencia de sacudida.** Un nodo callado se reporta como `unknown`, nunca como «tranquilo».
4. **Releases desde el historial.** Las notas se arman a partir de commits bilingües verificados por un gate.
5. **Transparencia.** Código AGPL-3.0, pruebas reproducibles y zonas ciegas publicadas.

## Estado del proyecto

- **PWA**: manifest instalable, service worker generado con precache de 29 archivos, funcionamiento offline y aviso de actualización.
- **Escritorio**: Tauri 2 con webview del sistema (WKWebView / WebView2 / WebKitGTK), sin Electron ni Chromium empaquetado.
- **Servidor**: `vrem-server` en Rust con pollers USGS/EMSC, normalización, deduplicación, SSE, `/eew/estimate` y servidor estático de la PWA.
- **Docker**: imagen `ghcr.io/xdfkenny/vrem-server` para `linux/amd64` y `linux/arm64`.
- **EEW nativa**: precisión de alerta **100 %** en la grilla sintética de validación (72 casos, 3.5–7.25 M, 25–150 km); ver [EEW de una estación](eew-nativa.html) para las métricas y sus límites honestos.
