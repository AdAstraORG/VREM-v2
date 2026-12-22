# Alertas y entrega

VREM no depende de un solo servidor para que una alerta llegue. La capa de entrega combina varios caminos independientes para reducir la zona ciega de comunicación.

## Flujo de una alerta

```text
fuente oficial anchor/confirm (USGS/EMSC) ─▶ /stream event: alert
                                                │
            ┌───────────────────────────────────┼──────────────────────────┐
            ▼                                   ▼                          ▼
     PWA / escritorio                  relay P2P (TREM-Core-p2p)     bots / ntfy push
     sonido + voz + banner             vecinos sin servidor central   Discord/webhook/teléfono
```

## Disparo y umbrales

- **Roles de fuente**: solo `anchor` y `confirm` pueden originar una alerta cuando su estado está `live`.
- **Umbrales por ámbito** (en `data/region/venezuela.json`): magnitud mínima para guardar (`2.5`), para alertar en Venezuela (`4.0`) y para vecinos (`6.0`).
- **Frescura**: un evento más viejo que la guarda de reinicio (`900 s`) se trabaja como historial y nunca produce una nueva alerta.
- **Cancelaciones**: una cancelación de una fuente siempre gana y se muestra; el evento `record` la propaga para apagar cualquier alerta en pantalla.
- **Reportes sentidos**: son observaciones, jamás disparan alertas.

## Relay P2P

El módulo `net/p2p/` implementa un mesh de gossip sobre WebSocket en Bun, sin dependencias:

- Exactly-once por identidad de trama, con seen-set y TTL para evitar bucles.
- Salida NAT mediante conexiones dial-out.
- Revalidación en cada receptor; la decisión de alerta no cambia.
- **Apagado por defecto** hasta configurar semillas o `config/p2p.json`.

## Push al teléfono (ntfy)

El publicador `net/push/` envía alertas clasificadas a tópicos ntfy por estado y nacionales, con niveles primario/fallback y escalera de prioridad derivada de los umbrales de la región. Las cancelaciones nunca se suprimen. El contrato completo está en `docs/push.md`.

## Bots de chat

`bots/vrem-bot` es un cliente puro de `/stream` para Discord u otro chat autoalojado:

- Deduplicación por `record_id`.
- Filtros por magnitud y ámbito.
- Horas de silencio que nunca silencian magnitudes graves (≥ 5.5).
- Backoff honesto ante fallos de red.
- Interfaz `Sender` delgada para envolverlo como plugin de MPR.

## Reportes «¿Lo sentiste?» y panel de sentidos

- Endpoint `POST /felt` con `nonce`, `client_id`, `felt_at_utc`, banda de intensidad y ubicación opcional.
- La ubicación precisa **nunca se almacena**: se reduce al centroide público del municipio antes de guardar o emitir.
- El agregado es una mediana ponderada con decaimiento exponencial (vida media de 1 hora), no un promedio, para que un reporte extremo no invente un desastre.
- En el servicio Rust de la imagen Docker, `/felt` y `/felt/aggregate` ofrecen conteo y agregado básico; el agregado completo por municipio y el mapa de sentidos viven en la interfaz y en `net/` (Bun).

## Nota sobre la implementación Rust vs Bun

La imagen Docker usa `vrem-server` (Rust) para el servidor principal. La capa Bun (`net/`, `bots/`) sigue siendo la implementación de referencia para relay P2P, ntfy y bots, y puede convivir en la misma red. Los clientes consumen el mismo contrato de registros y SSE, así que apuntar un bot o relay al servidor Rust funciona sin cambiar el modelo de datos.
