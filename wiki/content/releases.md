# Canales de release

VREM publica releases trazables desde el historial de commits. Un release no es un zip olvidado: es un tag sobre una historia cuyos mensajes son las notas, cortado solo cuando el gate completo está verde.

## Canales

| Canal | Tag | Significado |
|---|---|---|
| Stable | `vX.Y.Z` | Cortado a mano cuando el liderazgo lo indica. |
| Snapshot semanal | `snapshot/YYYY.WW` | Instantánea semanal derivada de la fecha del commit, no del reloj de pared. |

## Artefactos publicados

Cada release estable incluye:

- **PWA instalable**: `VREM-pwa-<tag>.tar.gz` (estático, listo para servir o Cloudflare Pages).
- **Windows**: instalador NSIS y MSI (x64, arm64, ia32).
- **macOS**: `.dmg` / `.app` para Apple Silicon e Intel.
- **Linux**: `.deb`, `.rpm` y AppImage (amd64 y arm64).
- **Docker**: `vrem-docker-<tag>.tar.gz` con `install.sh`, `docker-compose.yml` y `.env.example`, además de la imagen en `ghcr.io/xdfkenny/vrem-server:<tag>`.
- **Wiki**: `VREM-wiki-<tag>.tar.gz` con el sitio estático listo para subir a Cloudflare Pages (subdominio `vrem.xdfke.me`).
- **Notas bilingües** (es-VE / en-US) ensambladas desde los mensajes de commit.

Los builds nativos se suben a un borrador de release; una persona revisa y publica. Las imágenes Docker se publican automáticamente desde `main` (`latest` + `sha-*`) y desde tags `v*`.

## Flujo de CI

| Workflow | Disparo | Qué hace |
|---|---|---|
| `commits.yml` | push / PR | Gate de mensajes de commit bilingües y rebase |
| `tests.yml` | push / PR | Ejecuta `tool/verify.sh` (todas las suites) |
| `docker.yml` | push a main, tags `v*`, manual | Compila y publica imagen multi-arquitectura GHCR y bundle de instalación |
| `artifacts.yml` | tags `v*`, `snapshot/*`, manual | Compila PWA y apps Tauri para todas las plataformas, adjunta al release |
| `release.yml` | cron semanal / manual | Corta tag y borrador de release desde las notas de commit |

## Probar un release localmente

```bash
# Cortar un plan de snapshot sin crear nada
bash tool/release.sh --channel snapshot

# Verificar que todos los gates están verdes
bash tool/verify.sh

# Construir el bundle Docker local
bash tool/release/docker-bundle.sh v0.2.0 dist/docker

# Construir la PWA localmente
cd apps/pc && bun install --frozen-lockfile && bun run --filter @trem/web build
```

## Pull de la imagen Docker

```bash
docker pull ghcr.io/xdfkenny/vrem-server:latest
docker pull ghcr.io/xdfkenny/vrem-server:v0.2.0
```

Los tags por versión son inmutables; `latest` sigue a `main`. Para producción conviene fijar una versión y actualizar deliberadamente.
