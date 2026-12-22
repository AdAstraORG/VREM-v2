# Servidor con Docker

VREM publica una imagen todo-en-uno: **servidor Rust + PWA compilada**. Un solo contenedor sirve la interfaz en `/`, el flujo SSE en `/stream`, la API de EEW nativa en `/eew/estimate` y el resto de endpoints de VREM-NET.

- Imagen: `ghcr.io/xdfkenny/vrem-server:latest` (también por versión, `:v0.2.0`, y por commit).
- Arquitecturas: `linux/amd64` y `linux/arm64`.
- Usuario no root (uid 10001), imagen base Debian slim, healthcheck incluido.

## Instalación en un comando (paquete del release)

Cada release estable adjunta un paquete `vrem-docker-<versión>.tar.gz` que contiene `install.sh`, `docker-compose.yml` y `.env.example` listos para usar:

```bash
# descarga y descomprime el bundle del release
tar -xzf vrem-docker-v0.2.0.tar.gz
cd vrem-docker-v0.2.0
./install.sh
```

El script escribe la configuración en `./vrem/`, hace `docker pull` de la imagen, levanta el contenedor en segundo plano y espera a que `/health` responda.

## Instalación manual con Docker Compose

```bash
# 1. Crear un directorio de trabajo
mkdir vrem && cd vrem

# 2. Copiar el compose (o descargarlo del repositorio)
curl -fsSLO https://raw.githubusercontent.com/xdfkenny/VREM-v2/main/docker-compose.yml

# 3. Opcional: personalizar variables
cat > .env <<'EOF'
VREM_IMAGE=ghcr.io/xdfkenny/vrem-server:latest
VREM_PORT=8787
VREM_NO_POLL=0
EOF

# 4. Arrancar
docker compose up -d

# 5. Ver logs y estado
docker compose logs -f
curl -fsS http://localhost:8787/health
```

## Instalación sin compose

```bash
docker run -d \
  --name vrem \
  --restart unless-stopped \
  -p 8787:8787 \
  ghcr.io/xdfkenny/vrem-server:latest
```

Abre `http://localhost:8787/` en tu navegador. La PWA se puede instalar desde ahí mismo con el botón de instalación.

## Variables de entorno

| Variable | Valor por defecto | Descripción |
|---|---|---|
| `VREM_NET_PORT` | `8787` | Puerto de escucha dentro del contenedor |
| `VREM_NET_HOST` | `0.0.0.0` | Interfaz de escucha |
| `VREM_ROOT` | `/app` | Directorio raíz con `config/` y `data/` |
| `VREM_WEB_DIR` | `/app/web` | Directorio de la PWA compilada |
| `VREM_NO_POLL` | `0` | `1` desactiva los pollers de fuentes externas (modo replay/offline) |
| `VREM_EEW_PGA_LOG10_BIAS` | `0` | Ajuste fino de calibración de PGA para la EEW nativa |
| `VREM_EEW_DISTANCE_SCALE` | `1` | Factor de escala de distancia hipocentral |
| `VREM_EEW_MAG_BIAS` | `0` | Sesgo de magnitud (solo si un estudio regional lo justifica) |

## Endpoints principales

| Ruta | Método | Para qué |
|---|---|---|
| `/` | GET | PWA instalable e interfaz |
| `/health` | GET | Salud del servidor y de cada fuente |
| `/records?limit=50` | GET | Últimos eventos normalizados |
| `/stream` | GET | SSE: `record`, `alert`, `health`, `detection` |
| `/alerts` | GET | SSE solo de alertas |
| `/eew/info` | GET | Documentación de la EEW nativa y defaults |
| `/eew/estimate` | POST | Analiza 3 componentes y devuelve magnitud, distancia, epicentro, etc. |
| `/ingest/node` | POST | Ingesta de tramas de nodos comunitarios |
| `/felt` | POST | Reportes «¿lo sentiste?» |
| `/felt/aggregate` | GET | Resumen de reportes sentidos |
| `/data/*.json` | GET | Geografía de Venezuela usada por el mapa |

Ejemplo de prueba rápida:

```bash
curl -sS http://localhost:8787/health | jq .
curl -sS -N http://localhost:8787/stream | head -n 20
```

## Configuración de fuentes y nodos

La configuración vive en el repositorio y se copia dentro de la imagen (`/app/config`, `/app/data`). Para cambiar umbrales, fuentes o el registro de nodos sin reconstruir la imagen, monta un volumen:

```yaml
volumes:
  - ./config:/app/config:ro
  - ./data:/app/data:ro
```

Los archivos relevantes son `config/sources.json` (registro de fuentes y umbrales por rol), `config/nodes.json` (registro comunitario) y `data/region/venezuela.json` (bbox, umbrales y correlación).

## Actualizar

```bash
docker compose pull
docker compose update 2>/dev/null || docker compose up -d
```

La PWA detectará la nueva versión en la siguiente visita (su service worker se versiona con el hash de los archivos).

## Operación y seguridad

- El servidor no guarda secretos en la imagen ni en el repo.
- Por defecto escucha en todas las interfaces **dentro del contenedor**; publica solo `127.0.0.1:8787:8787` o ponlo detrás de Caddy/Nginx con TLS si lo expones a Internet.
- El contenedor corre como usuario sin privilegios y con `no-new-privileges` en el compose.
- La ingesta de nodos requiere tokens bearer emitidos y registrados por hash (ver [Nodos comunitarios](nodos.html)).
- Si solo quieres probar sin salir a Internet, levanta con `VREM_NO_POLL=1` y usa un feed guardado:

```bash
docker run --rm -p 8787:8787 -e VREM_NO_POLL=1 \
  ghcr.io/xdfkenny/vrem-server:latest \
  vrem-server --root /app --no-poll --replay /app/data/replay/events/2018-carupano.json
```

## Compilar la imagen localmente

```bash
docker build -t vrem-server:local .
docker run --rm -p 8787:8787 vrem-server:local
```

El `Dockerfile` es multi-etapa: compila la PWA con Bun, compila `vrem-server` en Rust con Cargo y copia solo el binario y los archivos estáticos a una imagen Debian slim.
