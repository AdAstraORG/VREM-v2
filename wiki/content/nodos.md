# Nodos comunitarios

La red oficial venezolana está registrada pero prácticamente oscura: 0 de 27 estaciones transmitiendo, último dato de julio de 2024. La única forma realista de tener alerta temprana local es construir la capa de detección con sensores ciudadanos asequibles.

## Tipos de nodo

| Nodo | Qué aporta | Estado |
|---|---|---|
| Teléfono Android (acelerómetro) | Detección local, calibración de ruido, reportes | Implementado en `apps/android` + daemon en app |
| Raspberry Shake / SeedLink | Datos de velocidad continuos vía `slagg` | Agregador `node/slagg` |
| Sensor casero / estación estudiantil | Cobertura de bajo costo | Protocolo abierto en `node/` |

## Daemon de nodo (`node/`)

El daemon está escrito solo con la biblioteca estándar de Python 3.9+ (sin numpy ni ObsPy) para que quepa en una computadora de estudiante o Raspberry Pi:

- `ShakeFilter`: detecta sacudida en el acelerómetro y comprime observaciones.
- `onsite_eew.py`: picker EEW de una estación (STA/LTA + Pd/τc/PGA), con la magnitud marcada como no calibrada.
- `slagg`: agregador SeedLink v3/v4.
- `daemon.py`: transporte con WAL, reintentos, consentimiento explícito y backoff.

Cada nodo envía tramas JSON por `POST /ingest/node` con un token bearer. El servidor:

1. Valida la trama y el consentimiento (`node.consent.granted = true`).
2. Mide su propio reloj de llegada; nunca confía en la hora declarada por el nodo.
3. Registra el nodo como `unregistered`, `observed` o `trusted` según `config/nodes.json`.
4. Las detecciones de nodos se convierten en registros `kind: "community-detection"` con `uncalibrated: true`, procedencia `model`, y se emiten como `event: detection` — nunca como alerta oficial.

## Registrar un nodo

1. Genera un token en la máquina del nodo y su hash SHA-256:

```bash
python3 -c "import secrets,hashlib; t=secrets.token_urlsafe(32); print(t); print(hashlib.sha256(t.encode()).hexdigest())"
```

2. Copia el token al archivo de configuración del nodo.
3. Añade una entrada en `config/nodes.json` con `node_id`, `token_sha256`, `trust`, `role` y coordenadas reales.
4. El archivo es recargado por fecha de modificación; no hace falta reiniciar.

> Las coordenadas del nodo son declaradas y valen lo que vale su token. Un nodo no puede escalar a `trusted` por sí mismo: la promoción es una edición humana del registro cuando hay corroboración.

## Límite físico que hay que decir en voz alta

Un teléfono en un piso alto tiene un piso de ruido de ~3.8 mg. Con ese piso, solo detecta de forma fiable eventos de **M ~4.0 a 10 km, M ~5.0 a 25 km, M ~5.7 a 50 km o M ~6.4 a 100 km**. No es un detector regional: es un disparador local que confirma segundos después que el suelo se movió *aquí*. Para eventos lejanos, la atenuación hace que el teléfono no vea nada útil; para eso está la red de estaciones de banda ancha y el ancla oficial.

## Flujo completo de una detección local

```text
teléfono/sensor ─▶ picker onsite ─▶ trama de nodo ─▶ POST /ingest/node
      ─▶ registro community-detection ─▶ SSE event: detection
      ─▶ consumidores (conteo regresivo hablado, bots, mapa)
```

La detección no entra a `alert` ni dispara notificaciones de pánico. El motor de decisión de alertas (`mayTrigger`) está separado a propósito.
