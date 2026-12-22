# Instalar VREM

VREM tiene dos piezas: **VREM-Client** (la aplicación que ves) y **VREM-Proxy** (el servidor que ingiere y detecta). El cliente puede ser app de escritorio compilada o PWA instalable desde el navegador.

## 1. VREM-Client de escritorio (Windows, macOS, Linux)

Descarga los binarios compilados desde la página de releases de [VREM-Client](https://github.com/xdfkenny/VREM-Client/releases):

- **Windows**: instalador NSIS y MSI para x64 y arm64.
- **macOS**: `.dmg` / `.app` para Apple Silicon y Intel.
- **Linux**: `.deb`, `.rpm` y AppImage para x86_64 y aarch64.

La app usa **Tauri 2** y el webview del sistema; no incluye Electron ni un Chromium propio. En el primer inicio configura la dirección del proxy (por ejemplo `127.0.0.1:8720` o la IP de tu servidor VREM-Proxy en la LAN); el botón **Buscar** prueba localhost y descubrimiento UDP en el puerto 8730.

## 2. PWA (navegador, Android, iOS, Windows, macOS, Linux)

El release de VREM-Client incluye `VREM-Client-pwa-<tag>.tar.gz` con el build web instalable (manifest + service worker + iconos). Sírvelo por HTTPS o `localhost` y:

1. Abre la URL en Chrome, Edge o Safari actualizado.
2. Usa el botón **Instalar app** de la interfaz o el menú del navegador («Instalar aplicación» / «Añadir a pantalla de inicio»).
3. En ajustes indica el servidor VREM-Proxy, por ejemplo `192.168.100.40:8720`. La PWA consulta directamente `http://<servidor>:8720/__proxy_status` y `/__live_feed`.

La PWA se ejecuta en el motor del navegador que ya tienes instalado; no descarga un segundo Chromium y la interfaz queda disponible sin conexión.

## 3. VREM-Proxy (el servidor)

Necesitas el proxy para recibir datos sísmicos. La forma más rápida es Docker:

```bash
docker pull ghcr.io/xdfkenny/vrem-proxy:latest
docker run -d --name gqproxy -p 8720:8720 -p 38000:38000 -p 8721:8721 -p 8730:8730/udp \
  ghcr.io/xdfkenny/vrem-proxy:latest
```

O usa el bundle del release (`vrem-proxy-docker-<tag>.tar.gz`) y ejecuta `./install.sh`. Más detalle en [Servidor con Docker](servidor-docker.html).

## Comprobar la conexión

- En VREM-Client el indicador superior debe mostrar el servidor y las estaciones activas.
- `curl http://localhost:8720/api/status` debe responder JSON con `stations` y `earthquakes`.
- Si el cliente de escritorio no conecta, revisa que el puerto 8720 esté accesible en la LAN y que el firewall lo permita.
