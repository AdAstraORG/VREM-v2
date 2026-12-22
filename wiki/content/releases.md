# Canales de release

Cada repositorio publica sus propios artefactos. Los releases se construyen desde CI y quedan asociados a un tag `v*`.

## VREM-Proxy (servidor)

Release actual: **v1.1.0** en [VREM-Proxy releases](https://github.com/xdfkenny/VREM-Proxy/releases).

| Artefacto | Descripción |
|---|---|
| `ghcr.io/xdfkenny/vrem-proxy:1.1.0` | Imagen multi-arquitectura `linux/amd64` + `linux/arm64` |
| `ghcr.io/xdfkenny/vrem-proxy:v1.1.0` y `:latest` | Alias de la misma imagen |
| `vrem-proxy-docker-v1.1.0.tar.gz` | Bundle instalador con `install.sh`, `docker-compose.yml`, `config.docker.json`, `.env.example` y `tools/discord_alerts.py` |
| `.sha256` | Checksum del bundle |

La imagen incluye el binario Rust **`vrem-eew`**; el compose arranca `gqproxy`, `eew` y el servicio opcional `alerts`.

## VREM-Client (cliente)

Release actual: **v0.2.0** en [VREM-Client releases](https://github.com/xdfkenny/VREM-Client/releases). Reconstruye el cliente como consola de operaciones: explorador de eventos/estaciones con búsqueda, filtros y orden; lista de eventos activos; inspector con MMI, llegada P/S y ficha copiable; cronología sísmica y reproducción de propagación (1×–20×); detección de posibles enjambres; monitor de estaciones; paleta de comandos; atajos de teclado; capas y estilos de mapa; ajustes por pestañas y diseño móvil mejorado.

| Plataforma | Archivos |
|---|---|
| Windows | NSIS y MSI x64 / arm64 |
| macOS | `.dmg` y `.app.tar.gz` Apple Silicon / Intel |
| Linux | `.deb`, `.rpm` y AppImage x64 / arm64 |
| PWA / navegador | `VREM-Client-pwa-v0.2.0.tar.gz` (manifest + service worker + iconos) |

## Verificar un release

```bash
# Docker: descargar y probar
docker pull ghcr.io/xdfkenny/vrem-proxy:1.1.0
docker run --rm --entrypoint vrem-eew ghcr.io/xdfkenny/vrem-proxy:1.1.0 --version

# Bundle: comprobar checksum
shasum -a 256 -c vrem-proxy-docker-v1.1.0.tar.gz.sha256

# Cliente: construir y probar PWA localmente
git clone https://github.com/xdfkenny/VREM-Client.git
cd VREM-Client && npm ci && npm run build
```

## Flujo de CI

| Workflow | Repositorio | Qué hace |
|---|---|---|
| `CI` | ambos | Pruebas Python/Rust/nativas y build del cliente en cada push/PR |
| `Release` | VREM-Proxy | Pruebas, imagen multi-arquitectura GHCR, smoke test de Python + `vrem-eew`, bundle instalador |
| `Release` | VREM-Client | Bundle PWA y compilación Tauri para Windows, macOS y Linux en el borrador del release |

Los borradores se revisan y publican desde GitHub Releases; las imágenes GHCR se publican automáticamente en cada tag `v*`.
