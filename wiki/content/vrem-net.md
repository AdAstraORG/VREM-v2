# VREM-NET (Rust)

VREM-NET es la columna vertebral por la que pasan todos los datos: **un poller por fuente, independientemente de cuántos clientes haya**. La versión en producción dentro de la imagen Docker es un servidor Rust (`server/`) con cero dependencias de interfaz: `serde`, `serde_json` y `ureq` (TLS rustls) para los pollers.

## Flujo de datos

```text
USGS (all_hour.geojson) ─┐
EMSC (fdsnws query)     ─┼─▶ poller por fuente ─▶ normalizar ─▶ deduplicar ─▶ store en memoria
                                                                             │
                                     ┌───────────────────────────────────────┼──────────────┐
                                     ▼                                       ▼              ▼
                              SSE /stream                          POST /eew/estimate   PWA / escritorio
```

- **Normalización**: dialectos USGS y EMSC → registro v3 (`schema_version: 3`) con ubicación, magnitud y procedencia (`provenance.kind = "source"`).
- **Scoping**: el bbox de Venezuela (`data/region/venezuela.json`) filtra lo externo; los polígonos de estados y la costa clasifican `venezuela-mainland`, `venezuela-offshore` o `neighbour`.
- **Correlación**: dos fuentes que reportan el mismo sismo dentro de la ventana de tiempo, radio epicentral y banda de magnitud se fusionan en un solo registro con `sources[]` y `correlation`.
- **Actualizaciones**: si una fuente revisa un evento (`provisional → confirmed`), se actualiza el registro existente conservando su `record_id`.
- **Supresión por antigüedad**: tras reiniciar, los eventos más viejos que la guarda de frescura se ingieren como historial y nunca disparan alertas.
- **Salud por fuente**: estados `connecting → live → stale → offline` derivados de la edad del último dato y de los fallos de poll.

## Endpoints

| Ruta | Descripción |
|---|---|
| `GET /stream` | SSE. Al conectar envía hasta 50 registros históricos (`meta.snapshot = true`) y el estado de salud; luego emite `record`, `alert`, `health` y `detection`. |
| `GET /alerts` | SSE solo de eventos que pasan la política de disparo. |
| `GET /records?limit=50` | Registros normalizados ordenados por hora de origen descendente. |
| `GET /health` | Estado del servidor y de cada fuente. |
| `POST /eew/estimate` | EEW nativa de una estación (ver [EEW de una estación](eew-nativa.html)). |
| `POST /ingest/node` | Ingesta de tramas de nodos (valida forma básica, consentimiento y registro). |
| `POST /felt` | Reporte «¿lo sentiste?»; se emite como evento `felt`, nunca como alerta. |
| `GET /felt/aggregate` | Conteo y agregados básicos de reportes. |
| `GET /data/*.json` | Datos geográficos estáticos para el mapa. |

## Formato SSE

Cada evento sigue el formato estándar de Server-Sent Events:

```text
event: record
data: {"type":"record","data":{...registro v3...},"meta":{"snapshot":true}}

event: alert
data: {"type":"alert","data":{...registro v3...}}
```

Los eventos `record` llevan el registro completo con su procedencia. Los `alert` solo se emiten cuando la política lo permite: la fuente debe tener rol `anchor` o `confirm` y estar `live`, y el registro no puede venir marcado como edad suprimida.

## Política de disparo y deduplicación

- Solo fuentes **anchor** (USGS) y **confirm** (EMSC) pueden originar alertas cuando están `live`.
- Fuentes **verify** (IU.SDV, AM.R1818) se usan para verificación y salud; nunca disparan alertas.
- Un nodo comunitario produce registros `community-detection` con magnitud no calibrada y procedencia de modelo; entran al historial y al evento `detection`, no al evento `alert`.
- Las fuentes se configuran como datos en `config/sources.json`; añadir una fuente no requiere recompilar.

## Rendimiento

El servidor Rust compila a un binario único de ~5 MB, arranca en milisegundos y mantiene los registros en memoria. El sondeo y la normalización usan hilos del sistema; las conexiones SSE se atienden con un hilo ligero por cliente y un canal `mpsc`, con heartbeats cada 15 s. La carga esperada de una instancia comunitaria (decenas de clientes, dos fuentes oficiales) es mínima y cabe en una Raspberry Pi o en el plan más pequeño de cualquier VPS.

## Lo que el servidor Rust todavía no replica del NET en Bun

El NET en Bun (`net/`) sigue siendo la implementación de referencia para el contrato completo y sus suites. El servidor Rust cubre el camino de producción de la imagen Docker: fuentes, SSE, EEW nativa, ingesta básica de nodos, reportes sentidos y PWA estática. Funciones avanzadas como el relay P2P, el publicador ntfy, el agregado decayedo de reportes sentidos por municipio y los bots siguen viviendo en `net/` y `bots/` y se pueden conectar al mismo ecosistema. Está documentado como límite conocido, no oculto.
