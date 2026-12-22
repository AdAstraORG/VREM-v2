# Servidor con Docker (VREM-Proxy)

**VREM-Proxy** (el proxy compatible con GlobalQuake, antes `GQ-Proxy`) publica una imagen todo-en-uno con el servidor, el motor de detección, los aceleradores C, el sidecar nativo **vrem-eew** en Rust y el dashboard HTTP.

- Imagen: `ghcr.io/xdfkenny/vrem-proxy:latest` (y `:1.1.0`, `:v1.1.0`, `:1.1`, `:sha-...`).
- Arquitecturas: `linux/amd64` y `linux/arm64`.
- Bundle instalador adjunto al release: `vrem-proxy-docker-v1.1.0.tar.gz` + `.sha256`.

## Instalación en un comando (bundle del release)

```bash
# descarga desde https://github.com/xdfkenny/VREM-Proxy/releases
tar -xzf vrem-proxy-docker-v1.1.0.tar.gz
cd vrem-proxy-v1.1.0
./install.sh
```

El script crea `./gqproxy/` (o `GQPROXY_DIR`), escribe `.env`, hace `docker pull` de la imagen y levanta los servicios con Compose: `gqproxy`, `vrem-eew` (sidecar Rust) y el puente opcional de alertas Discord.

## Instalación manual con Docker Compose

```bash
mkdir vrem-proxy && cd vrem-proxy
cp /ruta/al/bundle/docker-compose.yml .
cp /ruta/al/bundle/config.docker.json .
cp /ruta/al/bundle/.env.example .env
# opcional: copiar tools/discord_alerts.py si quieres el servicio alerts
docker compose pull
docker compose up -d
```

O directamente sin bundle:

```bash
docker run -d --name gqproxy \
  -p 8720:8720 -p 38000:38000 -p 8721:8721 -p 8730:8730/udp \
  ghcr.io/xdfkenny/vrem-proxy:latest
```

## Puertos y servicios

| Puerto | Uso |
|---|---|
| `8720/tcp` | Dashboard y API HTTP: `/api/status`, `/__proxy_status`, `/__live_feed`, `/__discover_proxy` |
| `38000/tcp` | Protocolo nativo GlobalQuake v15 (clientes de escritorio, PWA vía puente HTTP) |
| `8721/tcp` | Ingesta WebSocket de nodos telefónicos VREM |
| `8730/udp` | Descubrimiento automático de nodos en la LAN |
| `8799/tcp` | Interno: sidecar nativo `vrem-eew` (`GET /health`, `POST /source`) |

## Variables de entorno del bundle

| Variable | Por defecto | Descripción |
|---|---|---|
| `GQPROXY_IMAGE` | `ghcr.io/xdfkenny/vrem-proxy:latest` (o la versión del bundle) | Imagen a usar |
| `GQPROXY_HTTP_PORT` | `8720` | Puerto del dashboard/API |
| `GQPROXY_PHONE_PORT` | `8721` | Puerto de nodos telefónicos |
| `GQPROXY_NATIVE_PORT` | `38000` | Protocolo nativo |
| `GQPROXY_DISCOVERY_PORT` | `8730` | Descubrimiento UDP |

## Sidecar nativo EEW (Rust)

La imagen incluye `vrem-eew`; el servicio `eew` del compose lo ejecuta en `:8799` y `config.docker.json` ya apunta `e3ws.url` a `http://eew:8799` con `enabled: true`.

```bash
docker run --rm --entrypoint vrem-eew ghcr.io/xdfkenny/vrem-proxy:1.1.0 --version
# vrem-eew 1.0.0 (vrem-eew-e3ws-physics@2)
```

El servicio responde a `POST /source` con la ventana de 3 ejes alrededor del pick P (base64 int32 LE, micro-m/s²) y devuelve magnitud, distancia, profundidad asumida, back-azimut, epicentro y latencia. Ver [EEW de una estación](eew-nativa.html).

## Configuración

La configuración vive en `config.docker.json` (montado en `/app/config.json`). Para cambiar fuentes, puertos o el sidecar:

```yaml
volumes:
  - ./config.docker.json:/app/config.json:ro
  - ./data:/app/data
  - ./stations:/app/stations
```

Los datos y logs se guardan en `./data` y `./stations`.

## Verificar que está vivo

```bash
curl -sS http://localhost:8720/api/status | python3 -m json.tool | head
curl -sS http://localhost:8720/__proxy_status | head -c 200
curl -sS "http://localhost:8720/__live_feed?sinceRev=-1" | head -c 200
```

## Seguridad y operación

- El dashboard/API y el protocolo nativo no tienen autenticación: úsalos en loopback/LAN de confianza o detrás de un proxy autenticado.
- El contenedor corre como usuario `1000:1000`.
- El webhook de Discord nunca se guarda en el repo: usa `GQPROXY_DISCORD_WEBHOOK` o `./data/discord_webhook.txt`.
