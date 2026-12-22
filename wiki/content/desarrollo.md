# Desarrollo y pruebas

VREM es un monorepo con varias capas y un solo gate de verificación. Antes de abrir un PR o publicar un tag, todo debe estar verde.

## Requisitos

| Herramienta | Versión | Para qué |
|---|---|---|
| Python | 3.10+ | Daemon de nodo, física Python de referencia, pruebas de esquema |
| Bun | 1.1+ | NET en Bun, paquete de física TS, cliente PC (React + Vite), bots |
| Rust | stable | Física gemela en Rust, servidor `vrem-server` |
| Node/Bun | — | Generador de la wiki (`node wiki/build.mjs`) |
| Docker | opcional | Construir y probar la imagen todo-en-uno |

## Estructura del repositorio

```text
apps/
  pc/          Cliente PC: PWA (apps/web), escritorio Tauri (apps/desktop), núcleo React
  android/     Cliente Android + paridad de calibración
server/        vrem-server en Rust: EEW nativa, normalización, SSE, PWA estática
net/           VREM-NET de referencia en Bun: P2P, push, felt, nodos
physics/       Física compartida TS + Rust con fixtures dorados
node/          Daemon de nodo, ShakeFilter, onsite_eew.py, slagg
bots/          Bot de chat
calibration/   Datos, ajuste de atenuación y registros de calibración
config/        Fuentes, nodos, push (datos, no código)
data/          Geografía de Venezuela, estaciones, fallas, replay
schemas/       Contratos JSON
docs/          Documentación técnica de ingeniería
wiki/          Fuente de esta wiki + generador estático
wiki-site/     Salida estática lista para Cloudflare Pages
tool/          verify.sh, release.sh, bundles, replay
```

## Gate único: `tool/verify.sh`

```bash
bash tool/verify.sh
```

Ejecuta, entre otras:

- **net** (`bun test` en `net/`, piso 90)
- **physics** (`bun test` en `physics/`, piso 44) y **physics rust** (`rustc --test seismology.rs`, piso 13)
- **node** (`python node/run_all.py`, piso 393)
- **pc** (`bun test` en `apps/pc/packages/core`, piso 201; con PWA suma 213)
- **bots** (`bun test` en `bots/`, piso 50)
- **android** (Gradle, se salta si no hay SDK)
- **schema records** (`jsonschema`, se salta si falta el paquete)
- **release cutter** y **replay catalog**

El gate del servidor Rust se añade como suite propia:

```bash
cd server && cargo test --locked
```

## Comandos útiles

```bash
# PWA
cd apps/pc && bun install --frozen-lockfile
bun run --filter @trem/web build

# Servidor Rust
cd server && cargo test --locked -- --nocapture
cargo run -- --root .. --replay ../net/test/fixtures/usgs-2018-carupano.json --no-poll --port 8787

# Wiki estática
node wiki/build.mjs
# resultado en wiki-site/ (subir a Cloudflare Pages, subdominio vrem.xdfke.me)

# Docker local
docker build -t vrem-server:local .
docker run --rm -p 8787:8787 vrem-server:local
```

## Formato de commits

Cada commit que un usuario puede notar lleva entradas bilingües `es-VE` y `en-US`, y un trailer `Platform:`:

```text
feat(server): add native single-station EEW endpoint

Platform: server

New(es-VE): el servidor estima magnitud y epicentro desde una estación
New(en-US): the server estimates magnitude and epicentre from one station
```

Habilita los hooks una vez:

```bash
git config core.hooksPath .githooks
```

El gate `tool/check/commits.sh` y `tool/release.sh` leen la misma gramática: las notas de release se construyen literalmente de los mensajes aprobados.

## Wiki: construir y publicar a mano

```bash
node wiki/build.mjs
```

Sube **el contenido de `wiki-site/`** a Cloudflare Pages y asígnalo al subdominio `vrem.xdfke.me`. No lo publiques en la raíz `xdfke.me`, que es el portafolio personal.
