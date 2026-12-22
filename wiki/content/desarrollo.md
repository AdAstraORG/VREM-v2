# Desarrollo y pruebas

VREM se divide en dos repositorios activos, cada uno con su propio CI:

| Repositorio | Contenido | Stack |
|---|---|---|
| [VREM-Proxy](https://github.com/xdfkenny/VREM-Proxy) | Proxy compatible con GlobalQuake, motor de detección, ingesta, protocolo nativo, dashboard, sidecar EEW nativo | Python 3.12 + numpy, C nativo, Rust (`native/vrem_eew`), Docker |
| [VREM-Client](https://github.com/xdfkenny/VREM-Client) | Cliente de escritorio y PWA instalable | React 19 + TypeScript + Vite + MapLibre + PMTiles, Tauri 2 (Rust) |

## VREM-Proxy

```bash
git clone https://github.com/xdfkenny/VREM-Proxy.git
cd VREM-Proxy
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python tools/build_native.py

# suite offline (el CI omite los dos scripts de red)
for t in tests/test_*.py; do
  case "$t" in tests/test_failover_live.py|tests/test_ingest.py) continue;; esac
  python "$t" || break
done

# sidecar EEW nativo en Rust (incluye grilla sintética de 72 casos)
cd native/vrem_eew && cargo test --locked -- --nocapture

# servidor en local
cd ../.. && python -m gqproxy
# dashboard: http://127.0.0.1:8720/  ·  protocolo nativo: 127.0.0.1:38000
```

El Dockerfile compila el sidecar Rust (`vrem-eew`) y lo incluye en la imagen Python final; el compose arranca `gqproxy`, `eew` y `alerts`.

## VREM-Client

```bash
git clone https://github.com/xdfkenny/VREM-Client.git
cd VREM-Client
npm ci
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build          # Vite + PWA (genera dist/sw.js)
npm run tauri build    # app de escritorio (requiere toolchain de cada SO)
```

- La PWA generada en `dist/` se empaqueta en cada release como `VREM-Client-pwa-<tag>.tar.gz`.
- Los instaladores Tauri se compilan en macOS, Linux y Windows mediante el workflow `Release`.

## Publicar un release

```bash
# VREM-Proxy
git tag -a v1.1.0 -m "VREM-Proxy v1.1.0"
git push origin v1.1.0
# → pruebas + imagen ghcr.io/xdfkenny/vrem-proxy + bundle Docker en el release

# VREM-Client
git tag -a v0.1.1 -m "VREM-Client v0.1.1"
git push origin v0.1.1
# → PWA + instaladores Tauri (Windows/macOS/Linux) en el release
```

## Wiki

La wiki vive en `wiki-site/` y está publicada en **https://vrem.xdfke.me** como Worker estático de Cloudflare (`vrem`). Para editarla, modifica `wiki/content/*.md`, ejecuta `node wiki/build.mjs` y vuelve a desplegar `wiki-site/`.
