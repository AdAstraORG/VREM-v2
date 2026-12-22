# VREM-NET / Proxy

**VREM-Proxy** es la columna vertebral por la que pasan todos los datos. Es un proxy local compatible con GlobalQuake que reemplaza al servidor público: ingesta, detecta, localiza, archiva y sirve a los clientes en el mismo protocolo nativo v15, además de exponer un dashboard y un puente HTTP para la PWA.

## Flujo de datos

```text
SeedLink (múltiples servidores) ─┐
Raspberry Shake CAPS (WebSocket) ─┤
USGS / StationView catálogo     ─┼─▶ ingesta ─▶ motor de detección ─▶ :38000 clientes GlobalQuake / VREM-Client
enlace GlobalQuake upstream     ─┤                 │
nodos telefónicos VREM (:8721)  ─┘                 ├─▶ vrem-eew :8799 (EEW nativa Rust, una estación)
                                                   ├─▶ archivo + dashboard/API :8720
                                                   └─▶ puente navegador /__proxy_status /__live_feed
```

## Componentes

- **Ingesta**: servidores SeedLink públicos, Raspberry Shake CAPS por WebSocket, inventario FDSN, catálogos USGS/StationView, enlace opcional al servidor GlobalQuake público, nodos telefónicos y sidecar E3WS.
- **Motor de detección**: puerto de la pila de GlobalQuake 0.11 con implementaciones de referencia en numpy y aceleradores nativos en C (`native/gqc...`, `native/locator.c`). Las pruebas verifican detector, localización, magnitud y archivo.
- **Sidecar nativo EEW**: `native/vrem_eew` en Rust, contrato `/source` compatible con `gqproxy/e3ws.py`, incluido en la imagen Docker.
- **Servidor de protocolo nativo**: serialización Java compatible con GlobalQuake (compat 15): handshake, estaciones, intensidades, hipocentros, clústeres, archivo y monitores.
- **Dashboard/API HTTP** (`:8720`): `/api/status`, `/api/sources`, `/api/memory`, `/api/profile`, y el puente PWA:
  - `GET /__proxy_status` — estado con CORS para el cliente web.
  - `GET /__live_feed?sinceRev=N` — estaciones, clústeres y sismos activos.
  - `GET /__discover_proxy` — descubrimiento para el navegador.
- **Puente de alertas Discord**: `tools/discord_alerts.py` opcional en el compose.

## Repositorio y pruebas

```bash
git clone https://github.com/xdfkenny/VREM-Proxy.git
cd VREM-Proxy
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python tools/build_native.py
python -m gqproxy

cd native/vrem_eew && cargo test --locked -- --nocapture
```

El CI del repositorio ejecuta la suite offline de Python, compila los aceleradores C, corre las pruebas Rust y valida la imagen Docker y el compose.
