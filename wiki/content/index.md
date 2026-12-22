# VREM Wiki

**VREM** (*Venezuela Real-time Earthquake Monitoring*) es una plataforma comunitaria de monitoreo y alerta sísmica temprana. Corre en compañía de las agencias oficiales: no inventa magnitudes oficiales, pero reduce la zona ciega de detección con nodos ciudadanos, detección multiestación y un estimador nativo de una sola estación.

> Esta wiki es documentación técnica y operativa. Ante un sismo fuerte, sigue siempre las indicaciones de **FUNVISIS** y **Protección Civil**. VREM es información referencial.

## Repositorios

| Repositorio | Qué es |
|---|---|
| [VREM-Proxy](https://github.com/xdfkenny/VREM-Proxy) | Servidor proxy compatible con GlobalQuake (`gqproxy`), motor de detección, ingesta SeedLink/CAPS/USGS, protocolo nativo v15, dashboard HTTP, puente para navegador y sidecar **vrem-eew** en Rust. Imagen Docker multi-arquitectura. |
| [VREM-Client](https://github.com/xdfkenny/VREM-Client) | Último cliente VREM EEW: escritorio **Tauri 2** (Windows, macOS, Linux; webview del sistema, sin Electron) + **PWA instalable** para navegador/móvil. Consume el proxy en vivo. |

## Qué puedes hacer hoy

- **Instalar VREM-Client** como PWA desde el navegador o descargar la app de escritorio compilada para Windows, macOS y Linux.
- **Levantar VREM-Proxy con Docker**: `docker pull ghcr.io/xdfkenny/vrem-proxy:latest` o usar el bundle `vrem-proxy-docker-<tag>.tar.gz` con `./install.sh`.
- **Conectar nodos** (teléfonos o estaciones) y obtener alertas tempranas con el motor multiestación y el sidecar nativo de una estación.
- **Auditar** la matemática: atenuación calibrada, EEW nativa en Rust con validación sintética publicada y pruebas en ambos repositorios.

## Enlaces rápidos

| Quiero… | Ir a |
|---|---|
| Instalar el cliente (PWA o escritorio) | [Instalar VREM](instalar.html) |
| Levantar VREM-Proxy con Docker | [Servidor con Docker](servidor-docker.html) |
| Entender la EEW de una sola estación | [EEW de una estación](eew-nativa.html) |
| Ver la arquitectura del proxy | [VREM-NET / Proxy](vrem-net.html) |
| Revisar releases y artefactos | [Canales de release](releases.html) |

## Arquitectura en una imagen

```text
SeedLink · Raspberry Shake CAPS · USGS · upstream GlobalQuake
                         │
                         ▼
            VREM-Proxy (gqproxy + C + Rust)
   motor de detección · clústeres · localización · magnitud
   protocolo nativo :38000 · dashboard/API :8720 · nodos :8721
   sidecar vrem-eew :8799 (EEW nativa Rust de una estación)
          │                         │
          ▼                         ▼
   VREM-Client (Tauri)      VREM-Client (PWA / navegador)
   Windows/macOS/Linux       misma app compartida, sin Chromium extra
```

## Principios

1. **Una fuente, un ingesta.** Los clientes no abren conexiones independientes a las redes sísmicas; hablan con VREM-Proxy.
2. **Los números llevan su procedencia.** Una magnitud de una estación viaja marcada como no calibrada y la profundidad como asumida.
3. **La ausencia de datos no es ausencia de sacudida.** Un nodo o estación callado se reporta como sin datos, nunca como «tranquilo».
4. **Releases desde el historial.** Los tags publican imágenes Docker, bundles instaladores y binarios compilados con notas verificables.
5. **Transparencia.** Código abierto, pruebas reproducibles y límites publicados.

## Estado actual

- **VREM-Proxy v1.1.0**: imagen `ghcr.io/xdfkenny/vrem-proxy` (`linux/amd64` + `linux/arm64`), bundle Docker con `install.sh`, sidecar Rust `vrem-eew` incluido en la imagen y habilitado en `config.docker.json`.
- **VREM-Client v0.3.0**: consola de operaciones interactiva con explorador de eventos y estaciones, inspector de detalle, cronología sísmica y reproducción P/S, monitor de estaciones, detección de posibles enjambres, paleta de comandos (⌘K), atajos de teclado, capas/estilos de mapa, ajustes por pestañas, **voz en español del sistema para el conteo** (con clips como respaldo), **enlaces profundos `#event=`** para compartir eventos y preferencias de espacio de trabajo persistentes; instaladores Tauri para Windows (x64/arm64), macOS (Apple Silicon/Intel) y Linux (x64/arm64), más bundle PWA con manifest y service worker.
- **Wiki**: publicada en **https://vrem.xdfke.me/** mediante Cloudflare Workers (sitio estático).
